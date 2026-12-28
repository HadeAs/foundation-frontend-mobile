import { computed, ref, shallowRef } from 'vue';
import { warehouseApplicationApi as api, type ApplicationObject, type BoxMaterials } from '../services/warehouseApplication';
import type { MaterialLine } from '../services/vehicleLoading';
import type { LocationContainer } from '../services/locationBinding';
import { ApiRequestError, requestId } from '../services/nariRequest';
import { useWarehouseBatch } from './useWarehouseBatch';
import { useWarehouseApplicationPending } from './useWarehouseApplicationPending';

export function useWarehouseApplication() {
  // The scan order is also the submission order. Only individual boxes can accumulate.
  const scans = shallowRef<ApplicationObject[]>([]);
  const object = computed<ApplicationObject | null>(() => scans.value[scans.value.length - 1] ?? null);
  const boxes = computed(() => object.value?.scanType === 'BOX' ? scans.value : []);
  const multiple = computed(() => boxes.value.length > 1);
  const detail = shallowRef<BoxMaterials | null>(null);
  const completedVehicle = shallowRef<{ code: string; sapNos: string[] } | null>(null);
  const busy = ref(false);
  const writing = ref(false);
  const saved = useWarehouseApplicationPending();
  const { pending } = saved;
  const batch = useWarehouseBatch(saved.blocked);
  const batchPending = computed(() => !object.value && !pending.value ? batch.pending.value : null);
  const storageError = computed(() => saved.storageError.value || batch.storageError.value);
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const disabled = computed(() => busy.value || writing.value || !!detail.value || !!completedVehicle.value || !!storageError.value);
  const eligible = computed(() => !!object.value?.eligibility.allowed && object.value.totalMaterialQuantity > 0);
  const collecting = computed(() => boxes.value.length > 0 && eligible.value && (!pending.value || writing.value));
  const canSubmit = computed(() => !disabled.value && (object.value ? eligible.value : !!(pending.value || batchPending.value)));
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
  function resetView() { generation++; saved.select(null); scans.value = []; detail.value = null; completedVehicle.value = null; busy.value = false; notice.value = null; }
  function clear() { if (!storageError.value && !writing.value && !completedVehicle.value) resetView(); }
  function pause() { active = false; }
  function dispose() { active = false; resetView(); }
  function resume() {
    active = true;
    if (!saved.sameScope()) resetView();
    if (!writing.value) {
      // Keep the current box (or the cleared page) when waking. A storage repair can recover the latest entry.
      const target = multiple.value ? null : object.value?.object ?? pending.value?.input.object;
      saved.restore(target ?? (saved.storageError.value ? undefined : null));
      batch.restore();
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
      rejectDuplicate(code);
      const result = await readObject(code);
      if (!current()) return;
      batch.restore();
      if (storageError.value) return;
      if (batch.overlaps(result)) throw new Error('该料箱存在待核实的整批申请，请先核实原请求');
      if (append) {
        if (result.scanType !== 'BOX') throw new Error('料箱和料车不能一起申请，如需整车缴库请先清空页面');
        if (result.object.containerCode !== code) rejectDuplicate(result.object.containerCode);
        if (batch.pending.value) throw new Error('还有整批申请待核实，请先核实原请求');
        if (saved.blocked(result.object.containerCode)) throw new Error('该料箱有待核实的缴库申请');
        const rows = [...scans.value, result];
        batch.checkList(rows);
        saved.select(null);
        scans.value = rows;
        locate?.(rows.length - 1);
        return;
      }
      saved.restore(result.object);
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
    if (remaining.length === 1) saved.restore(remaining[0].object);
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
  async function submit() {
    if (!canSubmit.value || !active || !saved.sameScope()) return;
    if (multiple.value || batchPending.value) {
      const original = batchPending.value?.input;
      await run(async current => {
        const input = original ?? await batch.prepare(boxes.value, () => active && current(), readObject, latest => {
          scans.value = scans.value.map(row => row.object.containerCode === latest.object.containerCode ? latest : row);
        });
        if (!input || !active || !current()) return;
        writing.value = true;
        try {
          const number = await batch.send(input, !!original);
          if (!current()) return;
          resetView();
          notify('缴库申请成功，申请单号 ' + number);
        } catch (error) {
          if (current() && batch.pending.value) scans.value = [];
          throw error;
        } finally { writing.value = false; }
      });
      return;
    }
    const replay = !!pending.value;
    const value = object.value?.object;
    const input = pending.value?.input || { requestId: requestId(), object: { containerType: value!.containerType, containerCode: value!.containerCode }, version: value!.version };
    await run(async (current) => {
      batch.restore();
      if (storageError.value) return;
      if (object.value && batch.overlaps(object.value)) throw new Error('请先核实该料箱的整批申请');
      saved.begin(input, replay);
      writing.value = true;
      try {
        const result = await api.submit(input.object, input.version, input.requestId);
        if (result != null && (typeof result !== 'object' || Array.isArray(result) || 'resultType' in result ||
          (result.requestId != null && result.requestId !== input.requestId))) {
          throw new Error('申请回执与本次请求不一致，请核实后重试原请求');
        }
        saved.settle(input.requestId);
        if (!current()) return;
        resetView();
        const sapNos = Array.isArray(result?.sapDocumentNos) ? result.sapDocumentNos.filter(no => text(no)) : [];
        if (input.object.containerType === 'VEHICLE') {
          completedVehicle.value = { code: input.object.containerCode, sapNos };
        } else {
          notify(sapNos.length ? `缴库申请成功，缴库单号：${sapNos.join('、')}` : '缴库申请成功');
        }
      } catch (error) {
        if (!storageError.value) {
          // 408/409 can represent a partial SAP operation. Keep the original request for that container.
          if (!replay && error instanceof ApiRequestError && error.statusCode >= 400 && error.statusCode < 500 && ![408, 409].includes(error.statusCode)) {
            saved.settle(input.requestId);
            if (current() && object.value) {
              scans.value = [{ ...object.value, eligibility: { allowed: false, reason: error.message } }];
            }
          } else {
            saved.settle(input.requestId, error instanceof Error && error.message || '请求失败，请核实结果');
          }
        }
        throw error;
      }
      finally { writing.value = false; }
    });
  }
  return { boxes, multiple, totals, collecting, removeBox, batchPending, pending, storageError, object, orders, detail, completedVehicle, busy, writing, disabled, canSubmit, notice, notify, clear, pause, resume, dispose, scan, openMaterials, closeMaterials, submit };
}
