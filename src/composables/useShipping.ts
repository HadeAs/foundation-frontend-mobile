import { computed, ref, shallowRef } from 'vue';
import { shippingApi as api, shippingRequest, type ShippingObject, type ShippingReceipt, type ShippingRequest } from '../services/shipping';
import { ApiRequestError } from '../services/nariRequest';
import type { BoxMaterials } from '../services/warehouseApplication';
import type { MaterialLine } from '../services/vehicleLoading';
import type { LocationContainer, LocationSummary } from '../services/locationBinding';
import { usePendingSubmission, validSubmission } from './usePendingSubmission';

export function useShipping() {
  const object = shallowRef<ShippingObject | null>(null);
  const detail = shallowRef<BoxMaterials | null>(null);
  const shipped = shallowRef<ShippingReceipt | null>(null);
  const busy = ref(false);
  const writing = ref(false);
  const saved = usePendingSubmission<ShippingRequest>('shipping', (value): value is ShippingRequest => {
    const input = value as ShippingRequest;
    return validSubmission(value, ['scanType', 'scanCode']) && ['BOX', 'VEHICLE', 'LOCATION'].includes(input.scanType) && text(input.scanCode) &&
      (input.scanType === 'LOCATION' || input.scanType === input.object.containerType && input.scanCode === input.object.containerCode);
  });
  const { pending, storageError } = saved;
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const disabled = computed(() => busy.value || writing.value || !!detail.value || !!shipped.value || !!pending.value || !!storageError.value);
  const canSubmit = computed(() => !busy.value && !writing.value && !detail.value && !shipped.value && !storageError.value &&
    (!!pending.value || !!object.value?.eligibility.allowed && object.value.totalMaterialQuantity > 0));
  const materials = computed(() => object.value?.object.containerType === 'BOX' ? object.value.boxes.flatMap((box) => box.materials) : []);
  let generation = 0;
  let active = true;
  function notify(text: string, error = false) { notice.value = { text, error }; }
  function resetView() { generation++; object.value = null; detail.value = null; shipped.value = null; busy.value = false; notice.value = null; }
  function clear() { if (!pending.value && !storageError.value && !writing.value) resetView(); }
  function pause() { active = false; }
  function dispose() { active = false; resetView(); }
  function resume() {
    active = true;
    if (!saved.sameScope()) resetView();
    if (!writing.value) saved.restore();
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
  function text(value: unknown, max = 128) { return typeof value === 'string' && !!value.trim() && value.length <= max; }
  function optionalText(value: unknown) { return value === undefined || text(value); }
  function integer(value: unknown, min = 1) { return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= 2147483647; }
  function validLocation(value: LocationSummary) {
    return value && text(value.locationCode) && text(value.locationName) &&
      [value.locationType, value.floorCode, value.floorName, value.areaCode, value.areaName].every(optionalText);
  }
  function validContainer(value: LocationContainer | undefined) {
    return !!value && ['BOX', 'VEHICLE'].includes(value.containerType) && text(value.containerCode) && integer(value.version) && optionalText(value.containerName) &&
      (value.contentState === undefined || ['UNKNOWN', 'EMPTY', 'LOADED'].includes(value.contentState)) &&
      (value.runtimeUsage === undefined || ['MATERIAL', 'FIXTURE'].includes(value.runtimeUsage)) &&
      (value.location === undefined || validLocation(value.location));
  }
  function validMaterials(rows: MaterialLine[], total: number) {
    return Array.isArray(rows) && integer(total, 0) && rows.every((row) => row && text(row.orderNo) && text(row.materialCode) &&
      [row.materialName, row.unit, row.materialBatch, row.orderLineNo].every(optionalText) &&
      (row.lineType === 'PANEL' ? text(row.panelCode) && row.quantity === 1 : row.lineType === 'QUANTITY' && row.panelCode === undefined && integer(row.quantity))) &&
      new Set(rows.filter(row => row.lineType === 'PANEL').map(row => row.panelCode)).size === rows.filter(row => row.lineType === 'PANEL').length &&
      rows.reduce((sum, row) => sum + row.quantity, 0) === total;
  }
  async function scan(raw: string) {
    if (disabled.value || !active) return;
    clear();
    const code = raw.trim();
    if (!text(code)) { notify('请输入有效编码（最多128个字符）', true); return; }
    await run(async (current) => {
      const result = await api.getObject(code);
      if (!current()) return;
      if (!result || !validContainer(result.object) || !['BOX', 'VEHICLE', 'LOCATION'].includes(result.scanType) || result.scanCode !== code ||
        (result.scanType !== 'LOCATION' && (result.scanType !== result.object.containerType || result.object.containerCode !== code)) ||
        (result.scanType === 'LOCATION' && result.object.location && result.object.location.locationCode !== code) || !Array.isArray(result.boxes) || !integer(result.totalMaterialQuantity, 0) ||
        typeof result.eligibility?.allowed !== 'boolean' || (result.eligibility.reason !== undefined && !text(result.eligibility.reason, 500)) ||
        (!result.eligibility.allowed && !text(result.eligibility.reason, 500)) ||
        result.boxes.some((box) => !box || !text(box.boxCode) || !integer(box.version) || !validMaterials(box.materials, box.materialQuantity)) ||
        new Set(result.boxes.map((box) => box.boxCode)).size !== result.boxes.length ||
        result.boxes.reduce((sum, box) => sum + box.materialQuantity, 0) !== result.totalMaterialQuantity ||
        (result.object.containerType === 'BOX' && (result.boxes.length > 1 || result.boxes.some((box) => box.boxCode !== result.object.containerCode || box.version !== result.object.version)))) {
        throw new Error('对象或物料信息不完整，请重新扫描');
      }
      const panels = result.boxes.flatMap(box => box.materials.filter(row => row.lineType === 'PANEL'));
      if (new Set(panels.map(row => row.panelCode)).size !== panels.length) throw new Error('对象物料明细包含重复板件，请重新核实');
      object.value = result;
      if (!result.eligibility.allowed) notify(result.eligibility.reason!, true);
      else if (!result.totalMaterialQuantity) notify('当前对象无可处理物料', true);
    });
  }
  async function openMaterials(boxCode: string) {
    if (disabled.value || !active || object.value?.object.containerType !== 'VEHICLE' || !object.value.boxes.some((box) => box.boxCode === boxCode)) return;
    const selected = object.value;
    await run(async (current) => {
      const result = await api.getMaterials(boxCode);
      if (!current() || object.value !== selected) return;
      if (!result || !validContainer(result.box) || result.box.containerType !== 'BOX' || result.box.containerCode !== boxCode ||
        result.sourceSystem !== 'WMS' || !validMaterials(result.materials, result.totalQuantity)) throw new Error('本次 WMS 箱内物料信息不完整，请重试');
      // Detail query is read-only and must not replace the submission snapshot/version.
      detail.value = result;
    });
  }
  function closeMaterials() { if (active && !busy.value) detail.value = null; }
  async function submit() {
    if (!active || !canSubmit.value || !saved.sameScope()) return;
    const replay = !!pending.value;
    const input = pending.value?.input || shippingRequest(object.value!);
    await run(async (current) => {
      saved.save(input, pending.value?.reason || '正在确认本次成品发货结果');
      writing.value = true;
      try {
        let result;
        try { result = await api.submit(input); }
        catch (error) {
          if (!replay && error instanceof ApiRequestError && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408) saved.finish(input.requestId);
          throw error;
        }
        if (!result || typeof result !== 'object' || 'resultType' in result || result.requestId !== input.requestId || !text(result.shippingNo) || !validContainer(result.object) ||
          result.object.containerType !== input.object.containerType || result.object.containerCode !== input.object.containerCode ||
          result.object.version <= input.version || typeof result.canCreateLogisticsTask !== 'boolean' ||
          typeof result.processedTime !== 'string' || !Number.isFinite(Date.parse(result.processedTime))) {
          throw new Error('发货结果不完整，未能确认处理成功，请核实后重试原请求');
        }
        saved.finish(input.requestId);
        if (!current()) return;
        resetView();
        notify(`成品发货成功，发货单号：${result.shippingNo}`);
        if (result.object.containerType === 'VEHICLE' && result.canCreateLogisticsTask) shipped.value = result;
      } catch (error) { saved.failed(error); throw error; }
      finally { writing.value = false; }
    });
  }
  function dismissLogistics() { if (active && !busy.value) shipped.value = null; }
  return { pending, storageError, shipped, dismissLogistics, object, materials, detail, busy, disabled, canSubmit, notice, notify, clear, pause, resume, dispose, scan, openMaterials, closeMaterials, submit };
}
