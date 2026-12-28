import { computed, ref, shallowRef } from 'vue';
import { warehouseLogisticsApi as api, type WarehouseSiteOptions, type WarehouseLogisticsRequest } from '../services/warehouseLogistics';
import type { DestinationLocation, LocationCandidate } from '../services/logistics';
import type { BoxMaterials } from '../services/warehouseApplication';
import type { MaterialLine } from '../services/vehicleLoading';
import type { LocationContainer, LocationSummary } from '../services/locationBinding';
import { sameDestination } from '../services/logisticsValidation';
import { useTransportSource, type TransportSource } from './useTransportSource';
import { ApiRequestError, requestId } from '../services/nariRequest';

const text = (v: unknown, max = 128): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const optionalText = (v: unknown) => v === undefined || text(v);
const integer = (v: unknown, min = 1): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 2147483647;
function validLocation(value: LocationSummary | undefined) {
  return !!value && text(value.locationCode) && text(value.locationName) &&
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

function validLoad({ boxes, totalMaterialQuantity }: WarehouseSiteOptions) {
  if (!Array.isArray(boxes) || !integer(totalMaterialQuantity, 0)) return false;
  const boxCodes = new Set<string>();
  const panels = new Set<string>();
  let total = 0;
  for (const box of boxes) {
    if (!box || !text(box.boxCode) || boxCodes.has(box.boxCode) || !integer(box.version) ||
        !validMaterials(box.materials, box.materialQuantity)) return false;
    boxCodes.add(box.boxCode);
    total += box.materialQuantity;
    for (const row of box.materials) {
      if (row.lineType !== 'PANEL') continue;
      if (!row.panelCode || panels.has(row.panelCode)) return false;
      panels.add(row.panelCode);
    }
  }
  return total === totalMaterialQuantity;
}

export function useWarehouseLogistics() {
  const { source: scanSource, options, vehicle, site, proposed, replacement, resolveScan, needsConfirmation, accept } = useTransportSource(api, 'warehouse');
  const origin = computed(() => options.value?.origin ?? null);
  const loadDetails = computed(() => options.value?.object ? { ...options.value, object: options.value.object } : null);
  const needsRefresh = ref(false);
  const pending = shallowRef<WarehouseLogisticsRequest | null>(null);
  const scanType = computed(() => scanSource.value?.mode === 'vehicle' ? 'VEHICLE' : 'LOCATION');
  const scanCode = computed(() => scanType.value === 'VEHICLE' ? vehicle.value?.containerCode : origin.value?.locationCode);
  const hint = computed(() => {
    if (pending.value) return '请先核实缴库任务';
    if (!origin.value) return vehicle.value ? '请补扫起始库位' : '请扫描起始库位或料车';
    return vehicle.value ? '可重扫库位或料车' : '请补扫料车';
  });
  const destination = shallowRef<DestinationLocation | null>(null);
  const detail = shallowRef<BoxMaterials | null>(null);
  const choosing = ref(false);
  const busy = ref(false);
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const disabled = computed(() => busy.value || choosing.value || !!detail.value || !!pending.value || !!replacement.value);
  const candidates = computed(() => options.value?.destinations.map((item) => item.location) || []);
  const canSubmit = computed(() => !disabled.value && !needsRefresh.value && !options.value?.requiresVehicleScan && !!options.value?.eligibility.allowed && vehicle.value?.containerType === 'VEHICLE' && !!destination.value);
  let generation = 0;
  let active = true;
  function notify(message: string, error = false) { notice.value = { text: message, error }; }
  function clear() {
    generation++; accept(null); needsRefresh.value = false; pending.value = null; destination.value = null;
    detail.value = null; choosing.value = false; busy.value = false; notice.value = null;
  }
  function pause() { active = false; }
  function dispose() { active = false; clear(); }
  function resume() { active = true; }
  async function run(action: (current: () => boolean) => Promise<void>) {
    if (busy.value || !active) return;
    const id = generation;
    busy.value = true; notice.value = null;
    try { await action(() => id === generation); }
    catch (cause) { if (id === generation) notify(cause instanceof Error ? cause.message : '请求失败，请重试', true); }
    finally { if (id === generation) busy.value = false; }
  }
  function applySource(next: TransportSource<WarehouseSiteOptions>) {
    const previous = destination.value;
    const targets = next.options?.destinations ?? [];
    const retained = targets.find(item => item.location.locationCode === previous?.locationCode)?.location;
    accept(next);
    destination.value = previous ? retained ?? null : needsRefresh.value ? null : targets.find(item => item.recommended)?.location ?? null;
    needsRefresh.value = false;
    if (previous && !retained) notify('原目标地点已不可用，请重新选择', true);
  }
  function cancelReplacement() { if (active) proposed.value = null; }
  function confirmReplacement() {
    if (active && !busy.value && proposed.value) applySource(proposed.value);
  }
  async function scan(raw: string, fromVehicleApplication = false) {
    if (disabled.value || !active) return;
    const code = raw.trim();
    if (!text(code)) { notify('请输入有效编码（最多128个字符）', true); return; }
    await run(async (current) => {
      const next = await resolveScan(code, current, fromVehicleApplication);
      if (!next || !current()) return;
      const result = next.options;
      if (result) {
        if (!result.requiresVehicleScan && (!result.eligibility.allowed || !result.destinations.length)) {
          // A fresh denial for the displayed vehicle supersedes its old permission.
          if (site.value === result.origin.locationCode && vehicle.value?.containerCode === result.object?.containerCode) {
            needsRefresh.value = true;
            destination.value = null;
          }
          throw new Error(result.eligibility.allowed ? '当前无可用库房目标地点' : result.eligibility.reason);
        }
        if (!validLoad(result) || (result.requiresVehicleScan && result.boxes.length))
          throw new Error('载具与关联料箱信息不一致，请重新扫描');
        if (!result.destinations.length) throw new Error('当前无可用库房目标地点');
        const recommended = result.destinations.filter(item => item.recommended);
        if (recommended.length > 1 || (recommended.length === 1) !== !!result.recommendedDestination ||
            (result.recommendedDestination && !sameDestination(recommended[0].location, result.recommendedDestination)))
          throw new Error('推荐目标地点与候选集合不一致，请重新扫描');
      }
      if (needsConfirmation(next)) proposed.value = next;
      else applySource(next);
    });
  }
  async function refresh() {
    if (needsRefresh.value && vehicle.value) await scan(vehicle.value.containerCode);
  }
  function openChoice() {
    if (active && !disabled.value && !needsRefresh.value && candidates.value.length && (candidates.value.length > 1 || !destination.value)) {
      notice.value = null;
      choosing.value = true;
    }
  }
  function closeChoice() { if (active && !busy.value) choosing.value = false; }
  function choose(value: LocationCandidate) {
    if (!active || !choosing.value || busy.value) return;
    const match = candidates.value.find((item) => sameDestination(item, value));
    if (match) { destination.value = match; choosing.value = false; }
  }
  async function openMaterials(boxCode: string) {
    if (!active || disabled.value || !loadDetails.value?.boxes.some((box) => box.boxCode === boxCode)) return;
    await run(async (current) => {
      const result = await api.getMaterials(boxCode);
      if (!current()) return;
      if (!result || !validContainer(result.box) || result.box.containerType !== 'BOX' || result.box.containerCode !== boxCode ||
          !['LES', 'WMS'].includes(result.sourceSystem) || !validMaterials(result.materials, result.totalQuantity)) throw new Error('箱内物料信息不完整，请重试');
      detail.value = result;
    });
  }
  function closeMaterials() { if (active && !busy.value) detail.value = null; }
  async function submit() {
    if (!active || busy.value || !options.value || !vehicle.value || !scanCode.value || !destination.value ||
        (!pending.value && !canSubmit.value)) return;
    const source = options.value;
    const input: WarehouseLogisticsRequest = pending.value || { requestId: requestId(), scanType: scanType.value, scanCode: scanCode.value,
      object: { containerType: 'VEHICLE', containerCode: vehicle.value.containerCode },
      version: vehicle.value.version, destinationLocationCode: destination.value.locationCode,
      ...(source.bindingSnapshot ? { bindingSnapshot: source.bindingSnapshot } : {}) };
    await run(async (current) => {
      let result;
      pending.value = input;
      try { result = await api.create(input); }
      catch (cause) {
        if (current() && cause instanceof ApiRequestError && cause.statusCode >= 400 && cause.statusCode < 500 && cause.statusCode !== 408) {
          pending.value = null;
          if (cause.statusCode === 409) {
            needsRefresh.value = true;
            destination.value = null;
            throw new Error(cause.message + '，请刷新后重新选择目标');
          }
        }
        throw cause;
      }
      if (!current()) return;
      const task = result?.task;
      if (!result || typeof result !== 'object' || 'resultType' in result || result.requestId !== input.requestId || !task || !text(task.taskNo) ||
          typeof task.taskId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(task.taskId) || !integer(task.version) || task.vendor !== source.vendor || task.taskType !== source.taskType ||
          !validContainer(task.container) || task.container.version < input.version || task.container.containerCode !== input.object.containerCode || task.container.containerType !== input.object.containerType ||
          !validLocation(task.origin) || task.origin.locationCode !== source.origin.locationCode || !validLocation(task.destination) || task.destination.locationCode !== input.destinationLocationCode ||
          !['QUEUED', 'DISPATCHING', 'ACCEPTED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(task.status) || !text(task.statusName) ||
          !text(task.triggerMode) || !optionalText(task.agvCode) || !optionalText(task.agvName) || typeof task.createdTime !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(task.createdTime) || !Number.isFinite(Date.parse(task.createdTime))) {
        throw new Error('任务创建结果不完整，未能确认任务已创建，请核实后重试原请求');
      }
      clear(); notify(`缴库物流任务创建成功，任务编号：${task.taskNo}（${task.statusName}）`);
    });
  }
  return { options, origin, vehicle, replacement, cancelReplacement, confirmReplacement, loadDetails, hint, scanCode, scanType, destination, candidates, detail, choosing, busy, disabled, canSubmit, notice,
    pending, needsRefresh, refresh, notify, clear, pause, resume, dispose, scan, openChoice, closeChoice, choose, openMaterials, closeMaterials, submit };
}
