import { computed, ref, shallowRef } from 'vue';
import { logisticsApi as api, type SiteLogisticsOptions, type DestinationLocation, type CreateLogisticsRequest } from '../services/logistics';
import { checkOptions, checkTaskReceipt, validCode } from '../services/logisticsValidation';
import { ApiRequestError, requestId } from '../services/nariRequest';

type Current = () => boolean;
const message = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';

export function useLogisticsCreation() {
  const options = shallowRef<SiteLogisticsOptions | null>(null);
  const vehicle = computed(() => options.value?.object ?? null);
  const preselected = shallowRef<DestinationLocation | null>(null);
  const needsRefresh = ref(false);
  const site = computed(() => options.value?.origin.locationCode ?? '');
  const shipment = shallowRef<{ vehicleCode: string; shippingNo: string } | null>(null);
  const proposed = shallowRef<SiteLogisticsOptions | null>(null);
  const replacement = computed(() => proposed.value?.object ?? null);
  const pending = shallowRef<CreateLogisticsRequest | null>(null);
  const busy = ref(false);
  const issue = ref('');
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const search = ref('');
  const expandedFloor = ref<string | null>(null);
  const paired = computed(() => !!vehicle.value && !!site.value);
  const disabled = computed(() => busy.value || !!replacement.value || !!pending.value);
  const hint = computed(() => {
    if (pending.value) return '请先核实运输任务';
    if (!site.value) return '请扫描起始库位';
    return vehicle.value ? '可重扫新的料车' : '请补扫料车';
  });

  let generation = 0;
  let active = true;

  function setShipment(vehicleCode: string, shippingNo: string) {
    if (validCode(vehicleCode) && validCode(shippingNo)) shipment.value = { vehicleCode, shippingNo };
  }

  const candidates = computed(() => {
    if (pending.value || !options.value || issue.value || needsRefresh.value) return [];
    return options.value.destinations.map(item => item.location);
  });
  const visible = computed(() => {
    const key = search.value.trim().toLowerCase();
    return candidates.value.filter(item => [item.floorName, item.storageCode, item.storageName, item.locationName, item.locationCode]
      .some(value => value.toLowerCase().includes(key)));
  });
  const floors = computed(() => {
    type StorageGroup = { code: string; name: string; items: DestinationLocation[] };
    const groups = new Map<string, { code: string; name: string; count: number; storages: Map<string, StorageGroup> }>();
    for (const item of visible.value) {
      let floor = groups.get(item.floorCode);
      if (!floor) {
        floor = { code: item.floorCode, name: item.floorName, count: 0, storages: new Map() };
        groups.set(item.floorCode, floor);
      }
      let storage = floor.storages.get(item.storageCode);
      if (!storage) {
        storage = { code: item.storageCode, name: item.storageName, items: [] };
        floor.storages.set(item.storageCode, storage);
      }
      storage.items.push(item);
      floor.count++;
    }
    return Array.from(groups.values(), floor => ({ ...floor, storages: [...floor.storages.values()] }));
  });
  function setSearch(value: string) {
    search.value = value;
    expandedFloor.value = floors.value[0]?.code ?? null;
  }
  function filter(value: string) {
    if (disabled.value || !active) return;
    setSearch(value);
  }
  function toggleFloor(code: string) {
    if (disabled.value || !active) return;
    expandedFloor.value = expandedFloor.value === code ? null : code;
  }
  function notify(text: string, error = false) { notice.value = { text, error }; }
  function reset() {
    generation++;
    options.value = null;
    preselected.value = null;
    needsRefresh.value = false;
    shipment.value = null;
    proposed.value = null;
    pending.value = null;
    busy.value = false;
    issue.value = '';
    notice.value = null;
    setSearch('');
  }
  function clear() { if (!pending.value && !replacement.value) reset(); }
  function pause() { active = false; }
  function dispose() { active = false; reset(); }
  function resume() { active = true; }
  async function run(action: (current: Current) => Promise<void>) {
    if (busy.value || !active) return;
    const id = generation;
    busy.value = true;
    notice.value = null;
    try { await action(() => id === generation); }
    catch (error) { if (id === generation) notify(message(error), true); }
    finally { if (id === generation) busy.value = false; }
  }

  function applyOptions(result: SiteLogisticsOptions) {
    const selected = preselected.value;
    options.value = result;
    needsRefresh.value = false;
    issue.value = '';
    if (!result.requiresVehicleScan && !result.eligibility.allowed) issue.value = result.eligibility.reason!;
    else if (!result.destinations.length) issue.value = '当前起点没有可达的空闲目标地标';
    preselected.value = candidates.value.find(item => item.locationCode === selected?.locationCode) ?? null;
    if (!visible.value.length && candidates.value.length) setSearch('');
    if (!floors.value.some(floor => floor.code === expandedFloor.value)) expandedFloor.value = floors.value[0]?.code ?? null;
    if (issue.value) notify(issue.value, true);
    else if (selected && !preselected.value) notify('预选目标已不可用，请重新选择', true);
    else if (preselected.value && vehicle.value) {
      if (!visible.value.includes(preselected.value)) setSearch('');
      expandedFloor.value = preselected.value.floorCode;
      notify('已保留预选目标，请点选目标发起运输');
    }
  }
  async function scan(raw: string) {
    if (disabled.value || !active) return;
    const code = raw.trim();
    if (!validCode(code)) {
      notify('请输入有效编码（最多128个字符）', true);
      return;
    }
    await run(async current => {
      const origin = site.value;
      if (code === origin) throw new Error('请扫描料车，如需更换起始库位请先清空页面');
      const result = origin ? await api.getOptions(origin, code) : await api.getOptions(code);
      if (!current()) return;
      checkOptions(result, origin || code, origin ? code : undefined);
      if (origin && vehicle.value && vehicle.value.containerCode !== code) {
        if (!result.eligibility.allowed) throw new Error(result.eligibility.reason);
        proposed.value = result;
      } else applyOptions(result);
    });
  }
  function cancelReplacement() { if (active) proposed.value = null; }
  function confirmReplacement() {
    if (!active || busy.value || !proposed.value) return;
    applyOptions(proposed.value);
    proposed.value = null;
  }
  async function refresh() {
    if (needsRefresh.value && vehicle.value) await scan(vehicle.value.containerCode);
  }

  async function send(input: CreateLogisticsRequest) {
    await run(async current => {
      try {
        const receipt = await api.create(input);
        if (!current()) return;
        checkTaskReceipt(receipt, input);
        reset();
        notify('运输任务已创建');
      } catch (error) {
        if (!current()) return;
        const rejected = error instanceof ApiRequestError && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408;
        pending.value = rejected ? null : input;
        if (rejected && error.statusCode === 409) {
          needsRefresh.value = true;
          preselected.value = null;
          issue.value = error.message + '，请刷新后重新选择目标';
        }
        throw error;
      }
    });
  }
  async function submit(location: DestinationLocation) {
    const source = options.value;
    const car = vehicle.value;
    if (!active || disabled.value || !source || !location || !visible.value.includes(location) ||
      expandedFloor.value !== location.floorCode) return;
    if (source.requiresVehicleScan) {
      preselected.value = location;
      return;
    }
    if (!car || !source.eligibility.allowed) return;
    const shippingNo = shipment.value?.vehicleCode === car.containerCode ? shipment.value.shippingNo : undefined;
    await send({
      requestId: requestId(), object: { containerType: 'VEHICLE', containerCode: car.containerCode },
      version: car.version, vendor: source.vendor, taskType: source.taskType, originLocationCode: site.value,
      destinationMode: 'SPECIFIED', destinationLocationCode: location.locationCode,
      ...(source.bindingSnapshot ? { bindingSnapshot: source.bindingSnapshot } : {}), ...(shippingNo ? { shippingNo } : {})
    });
  }
  async function retry() {
    if (!active || busy.value) return;
    if (pending.value) await send(pending.value);
  }
  return {
    options, vehicle, site, paired, shipment, setShipment, hint, replacement, pending, issue, notice, busy, disabled,
    candidates, visible, floors, expandedFloor, search, filter, toggleFloor, notify, clear, pause, resume, dispose,
    scan, cancelReplacement, confirmReplacement, submit, retry, preselected, needsRefresh, refresh
  };
}
