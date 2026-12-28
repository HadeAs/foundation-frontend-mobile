import { computed, ref, shallowRef } from 'vue';
import { warehouseApplicationApi as api, type ApplicationObject, type BoxMaterials } from '../services/warehouseApplication';
import type { MaterialLine } from '../services/vehicleLoading';
import type { LocationContainer } from '../services/locationBinding';
import { ApiRequestError, requestId } from '../services/nariRequest';
import { useWarehouseBatch } from './useWarehouseBatch';
import { validApplicationReceipt, type ApplicationProof, type ApplicationResult } from '../services/warehouseApplicationResult';
import { useWarehouseApplicationPending, vehicleCode, type ApplicationInput, type PendingApplication } from './useWarehouseApplicationPending';

export function useWarehouseApplication() {
  // The scan order is also the submission order. Only individual boxes can accumulate.
  const scans = shallowRef<ApplicationObject[]>([]);
  const object = computed<ApplicationObject | null>(() => scans.value[scans.value.length - 1] ?? null);
  const boxes = computed(() => object.value?.scanType === 'BOX' ? scans.value : []);
  const multiple = computed(() => boxes.value.length > 1);
  const detail = shallowRef<BoxMaterials | null>(null);
  const completedVehicle = shallowRef<{ code: string; applicationNo: string; sapNos: string[] } | null>(null);
  const busy = ref(false);
  const writing = ref(false);
  const saved = useWarehouseApplicationPending();
  const { pending, storageError, entries } = saved;
  const batch = useWarehouseBatch();
  const rejection = ref('');
  const rejectionMessage = ref('');
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const disabled = computed(() => busy.value || writing.value || !!detail.value || !!completedVehicle.value || !!storageError.value);
  const eligible = computed(() => !!object.value?.eligibility.allowed && object.value.totalMaterialQuantity > 0);
  const collecting = computed(() => boxes.value.length > 0 && eligible.value && (!pending.value || writing.value));
  const canSubmit = computed(() => !disabled.value && eligible.value && !pending.value);
  const canVerify = computed(() => !disabled.value && !!pending.value && !pending.value.conflict);
  const totals = computed(() => {
    const orders = new Set<string>();
    let quantity = 0;
    for (const row of boxes.value) {
      quantity += row.totalMaterialQuantity;
      for (const line of row.boxes[0]?.materials ?? []) if (line.orderNo.trim()) orders.add(line.orderNo);
    }
    return { quantity, orders: orders.size };
  });
  const orders = computed(() => {
    const groups = new Map<string, { quantity: number; boxes: Map<string, MaterialLine[]> }>();
    for (const box of object.value?.boxes ?? []) {
      for (const material of box.materials) {
        let group = groups.get(material.orderNo);
        if (!group) {
          group = { quantity: 0, boxes: new Map() };
          groups.set(material.orderNo, group);
        }
        let rows = group.boxes.get(box.boxCode);
        if (!rows) {
          rows = [];
          group.boxes.set(box.boxCode, rows);
        }
        rows.push(material);
        group.quantity += material.quantity;
      }
    }
    return Array.from(groups, ([orderNo, group]) => ({
      orderNo,
      quantity: group.quantity,
      boxes: Array.from(group.boxes, ([boxCode, materials]) => ({ boxCode, materials }))
    }));
  });
  let generation = 0;
  let active = true;
  function notify(text: string, error = false) { notice.value = { text, error }; }
  function resetView() {
    generation++;
    saved.select(null);
    scans.value = [];
    detail.value = null;
    completedVehicle.value = null;
    busy.value = false;
    notice.value = null;
    rejection.value = '';
    rejectionMessage.value = '';
  }
  function clear() { if (!storageError.value && !writing.value && !completedVehicle.value) resetView(); }
  function pause() { active = false; }
  function dispose() { active = false; resetView(); }
  function resume() {
    active = true;
    if (!saved.sameScope()) resetView();
    if (!writing.value) {
      const repairing = !!storageError.value;
      saved.restore(repairing ? undefined : pending.value?.input.requestId ?? null);
      if (repairing && pending.value) scans.value = [];
      if (!storageError.value) return recoverApplications();
    }
  }
  async function recoverApplications() {
    const view = generation;
    const selected = pending.value?.input.requestId;
    const history = entries.value.filter(entry => !entry.conflict);
    // No page-wide busy lock. Scans of an unrelated box must not wait for history.
    for (const entry of history) {
      if (!active || !saved.sameScope() || storageError.value) return;
      if (!entries.value.some(row => row.input.requestId === entry.input.requestId)) continue;
      const visible = () => view === generation && selected === entry.input.requestId && !object.value && !busy.value;
      try {
        const result = await saved.reconcile(entry);
        if (visible() && saved.sameScope()) presentResult(entry, result, 'history');
      } catch (error) {
        if (visible() && saved.sameScope()) notify(error instanceof Error ? error.message : '请核对原申请', true);
      }
    }
  }
  async function run(action: (current: () => boolean) => Promise<void>) {
    if (busy.value || !active || !saved.sameScope()) return;
    const id = generation;
    busy.value = true;
    notice.value = null;
    try { await action(() => id === generation && saved.sameScope()); }
    catch (error) { if (id === generation && saved.sameScope()) notify(error instanceof Error ? error.message : '请求失败，请重试', true); }
    finally { if (id === generation) busy.value = false; }
  }
  function text(value: unknown, max = 128): value is string { return typeof value === 'string' && !!value.trim() && value.length <= max; }
  function optionalText(value: unknown) { return value === undefined || text(value); }
  function integer(value: unknown, min = 1) { return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 2147483647; }
  function validContainer(value: LocationContainer | undefined) {
    return !!value && ['BOX', 'VEHICLE'].includes(value.containerType) && text(value.containerCode) && integer(value.version) && optionalText(value.containerName) &&
      (value.contentState === undefined || ['UNKNOWN', 'EMPTY', 'LOADED'].includes(value.contentState)) &&
      (value.runtimeUsage === undefined || ['MATERIAL', 'FIXTURE'].includes(value.runtimeUsage)) &&
      (value.location === undefined || value.location && text(value.location.locationCode) && text(value.location.locationName) &&
        [value.location.locationType, value.location.floorCode, value.location.floorName, value.location.areaCode, value.location.areaName].every(optionalText));
  }
  function validMaterials(rows: MaterialLine[], total: number) {
    return Array.isArray(rows) && integer(total, 0) && rows.every((row) => row && text(row.orderNo) && text(row.materialCode) &&
      [row.materialName, row.unit, row.materialBatch, row.orderLineNo].every(optionalText) &&
      (row.lineType === 'PANEL' ? text(row.panelCode) && row.quantity === 1 : row.lineType === 'QUANTITY' && row.panelCode === undefined && integer(row.quantity))) &&
      new Set(rows.filter(row => row.lineType === 'PANEL').map(row => row.panelCode)).size === rows.filter(row => row.lineType === 'PANEL').length &&
      rows.reduce((sum, row) => sum + row.quantity, 0) === total;
  }
  async function readObject(code: string) {
    const result = await api.getObject(code);
    if (!result || !validContainer(result.object) || !['BOX', 'VEHICLE'].includes(result.scanType) || result.scanCode !== code ||
      result.scanType !== result.object.containerType || !Array.isArray(result.boxes) || !integer(result.totalMaterialQuantity, 0) ||
      typeof result.eligibility?.allowed !== 'boolean' || (!result.eligibility.allowed && !text(result.eligibility.reason, 500)) ||
      result.boxes.some((box) => !box || !text(box.boxCode) || !integer(box.version) || !validMaterials(box.materials, box.materialQuantity)) ||
      new Set(result.boxes.map((box) => box.boxCode)).size !== result.boxes.length ||
      new Set(result.boxes.flatMap(box => box.materials.filter(row => row.lineType === 'PANEL').map(row => row.panelCode))).size !==
        result.boxes.reduce((sum, box) => sum + box.materials.filter(row => row.lineType === 'PANEL').length, 0) ||
      result.boxes.reduce((sum, box) => sum + box.materialQuantity, 0) !== result.totalMaterialQuantity ||
      (result.object.containerType === 'BOX' && (result.boxes.length > 1 || result.boxes.some((box) => box.boxCode !== result.object.containerCode || box.version !== result.object.version)))) {
      throw new Error('对象或物料信息不完整，请重新扫描');
    }
    return result;
  }
  async function scan(raw: string, locate?: (index: number) => void) {
    if (disabled.value || !active) return;
    const append = collecting.value;
    if (!append) clear();
    const code = raw.trim();
    if (!text(code)) { notify('请输入有效编码（最多128个字符）', true); return; }
    await run(async current => {
      function rejectDuplicate(key: string) {
        const index = boxes.value.findIndex(row => row.object.containerCode === key || row.scanCode === key);
        if (index < 0) return;
        locate?.(index);
        throw new Error('该料箱已在清单中，请勿重复扫描');
      }
      async function canResumeScan(prior: PendingApplication): Promise<boolean> {
        if (!prior.conflict) {
          const result = await saved.reconcile(prior);
          if (!current()) return false;
          if (result.kind === 'SAP_REJECTED' || result.kind === 'PRE_SAP_FAILURE') return true;
          if (result.kind === 'SUCCEEDED') {
            // A related box or a different vehicle must not prompt dispatch of the original vehicle.
            if (!append && vehicleCode(prior.input) === code) showReceipt(prior, result.receipt);
            else notify('原申请已缴库，申请单号：' + result.receipt.applicationNo + '，缴库单号：' + result.receipt.sapDocumentNos.join('、'));
            return false;
          }
        }
        if (!append) saved.select(prior.input.requestId);
        throw new Error('该车或料箱有待核实的缴库申请，请核实原请求');
      }
      rejectDuplicate(code);
      // A scan alias or a vehicle may reveal another protected box only after resolution.
      // Always read a fresh version after a rejection releases the original application.
      let prior = saved.overlap([code]);
      let result: ApplicationObject;
      do {
        if (prior && (!(await canResumeScan(prior)) || !current())) return;
        result = await readObject(code);
        if (!current()) return;
        prior = saved.overlap([result.object.containerCode, ...result.boxes.map(box => box.boxCode)]);
      } while (prior);
      if (append) {
        if (result.scanType !== 'BOX') throw new Error('料箱和料车不能一起申请，如需整车缴库请先清空页面');
        if (result.object.containerCode !== code) rejectDuplicate(result.object.containerCode);
        const rows = [...scans.value, result];
        batch.checkList(rows);
        saved.select(null);
        scans.value = rows;
        locate?.(rows.length - 1);
        return;
      }
      scans.value = [result];
      if (!result.eligibility.allowed) notify(result.eligibility.reason!, true);
      else if (!result.totalMaterialQuantity) notify('当前对象无可处理物料', true);
    });
  }
  function removeBox(code: string) {
    if (disabled.value || !active || !collecting.value) return;
    const remaining = boxes.value.filter(row => row.object.containerCode !== code);
    if (!remaining.length) { resetView(); return; }
    scans.value = remaining;
    notice.value = null;
  }
  async function openMaterials(boxCode: string) {
    if (disabled.value || !active || object.value?.object.containerType !== 'VEHICLE' || !object.value.boxes.some((box) => box.boxCode === boxCode)) return;
    const selected = object.value;
    await run(async (current) => {
      const result = await api.getMaterials(boxCode);
      if (!current() || object.value !== selected) return;
      if (!result || !validContainer(result.box) || result.box.containerType !== 'BOX' || result.box.containerCode !== boxCode ||
        !['LES', 'WMS'].includes(result.sourceSystem) || !validMaterials(result.materials, result.totalQuantity)) throw new Error('箱内物料信息不完整，请重试');
      // Detail query is read-only and must not replace the submission snapshot/version.
      detail.value = result;
    });
  }
  function closeMaterials() { if (active && !busy.value) detail.value = null; }
  function selectPending(id: string) {
    if (disabled.value || !active || object.value) return;
    resetView();
    saved.restore(id);
  }

  function showReceipt(entry: PendingApplication, receipt: ApplicationProof) {
    resetView();
    const code = vehicleCode(entry.input);
    if (code) completedVehicle.value = { code, applicationNo: receipt.applicationNo, sapNos: receipt.sapDocumentNos };
    else notify('缴库申请成功，申请单号：' + receipt.applicationNo + '，缴库单号：' + receipt.sapDocumentNos.join('、'));
  }

  async function lookup(entry: PendingApplication, current: () => boolean, source: 'manual' | 'submit') {
    const result = await saved.reconcile(entry);
    if (current()) presentResult(entry, result, source);
  }

  function presentResult(original: PendingApplication, result: ApplicationResult, source: 'manual' | 'submit' | 'history') {
    switch (result.kind) {
      case 'SUCCEEDED':
        showReceipt(original, result.receipt);
        return;
      case 'SAP_REJECTED': case 'PRE_SAP_FAILURE': {
        resetView();
        // A previous response can still say "待核实" long after SAP rejected the application.
        const originalMessage = original.httpStatus && source === 'submit' ? original.reason : '';
        rejection.value = result.reason || originalMessage || (
          result.kind === 'SAP_REJECTED' ? 'SAP 拒绝本次缴库申请' : '本次申请在 SAP 建单前失败');
        if (originalMessage !== rejection.value) rejectionMessage.value = originalMessage;
        notify(rejection.value, true);
        return;
      }
      case 'SAP_PARTIAL': case 'SAP_UNKNOWN':
        if (source === 'manual') notify(result.kind === 'SAP_PARTIAL' ? 'SAP 已受理部分订单' : 'SAP 缴库结果暂无法确认', true);
        return;
      case 'VERIFY':
        if (source === 'manual') notify('尚未核实申请结果，请稍后核实或联系管理员', true);
    }
  }

  async function verify() {
    const entry = pending.value;
    if (!entry || !canVerify.value) return;
    await run(current => lookup(entry, current, 'manual'));
  }

  async function handleFailure(entry: PendingApplication, error: unknown, current: () => boolean) {
    const response = error instanceof ApiRequestError ? error : undefined;
    const status = response?.statusCode;
    const reason = error instanceof Error && error.message && error.message !== 'ok'
      ? error.message : '申请回执不完整或与本次请求不一致，请核实原请求';
    // A conflict warning can only tighten protection. Never infer a terminal result from text.
    const conflict = /(?:requestId|请求(?:号|标识|编号|ID)|幂等键).*(?:冲突|不同|不一致|已使用|被占用|重复|不匹配|conflict)/i.test(reason);
    if (!conflict && status && [400, 401, 403, 404, 422].includes(status) && response?.data == null) {
      saved.settle(entry);
      if (current()) {
        if (!multiple.value && object.value) scans.value = [{ ...object.value, eligibility: { allowed: false, reason } }];
        notify(reason, true);
      }
      return;
    }
    const record = saved.settle(entry, { reason, ...(conflict ? { conflict: true } : {}),
      ...(response ? { httpStatus: status, responseBody: response.responseBody, traceId: response.traceId } : {}) });
    if (!current() || !record) return;
    scans.value = [];
    notify(reason, true);
    // These statuses also cover unrelated failures. Only the original operation can settle them.
    if (!conflict && (status === 409 || status === 503)) {
      writing.value = false;
      await lookup(record, current, 'submit');
    }
  }

  async function submit() {
    const row = object.value;
    if (!canSubmit.value || !row || !active || !saved.sameScope()) return;
    await run(async current => {
      const { containerType, containerCode, version } = row.object;
      const input: ApplicationInput | undefined = multiple.value
        ? await batch.prepare(boxes.value, () => active && current(), readObject, latest => {
          scans.value = scans.value.map(item => item.object.containerCode === latest.object.containerCode ? latest : item);
        })
        : { requestId: requestId(), object: { containerType, containerCode }, version };
      if (!input || !active || !current()) return;
      const entry = saved.begin(input, row.boxes.map(box => box.boxCode));
      writing.value = true;
      try {
        let result: ApplicationProof;
        try {
          result = 'boxes' in input ? await api.submitBatch(input) : await api.submit(input.object, input.version, input.requestId);
          if (!validApplicationReceipt(result, input.requestId)) throw new Error('申请回执与本次请求不一致，请核实原请求');
        } catch (error) {
          await handleFailure(entry, error, current);
          return;
        }
        saved.settle(entry);
        if (current()) showReceipt(entry, result);
      } finally { writing.value = false; }
    });
  }
  return { boxes, multiple, totals, collecting, removeBox, entries, selectPending, pending, rejection, rejectionMessage, storageError,
    object, orders, detail, completedVehicle, busy, writing, disabled, canSubmit, canVerify, notice, notify, clear, pause,
    resume, dispose, scan, openMaterials, closeMaterials, submit, verify };
}
