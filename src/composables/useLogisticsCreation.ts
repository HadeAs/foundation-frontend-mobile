import { computed, ref, shallowRef } from 'vue';
import { logisticsApi as api, type SiteLogisticsOptions, type LocationCandidate, type CreateLogisticsRequest } from '../services/logistics';
import { locationBindingApi as locations, type LocationContainer } from '../services/locationBinding';
import { checkOptions, checkTaskReceipt, checkVehicle, validCode } from '../services/logisticsValidation';
import { ApiRequestError, requestId } from '../services/nariRequest';

type Current = () => boolean;
const message = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';

export function useLogisticsCreation() {
  const options = shallowRef<SiteLogisticsOptions | null>(null);
  const vehicle = shallowRef<LocationContainer | null>(null);
  const site = computed(() => options.value?.origin.locationCode ?? '');
  const shipment = shallowRef<{ vehicleCode: string; shippingNo: string } | null>(null);
  const replacement = shallowRef<LocationContainer | null>(null);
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
    if (pending.value || !options.value?.eligibility.allowed || issue.value) return [];
    return options.value.destinations.map(item => item.location);
  });
  const visible = computed(() => {
    const key = search.value.trim().toLowerCase();
    return candidates.value.filter(item => [item.floorName, item.areaName, item.locationName, item.locationCode]
      .some(value => value.toLowerCase().includes(key)));
  });
  const floors = computed(() => {
    const groups = new Map<string, { code: string; name: string; items: LocationCandidate[] }>();
    for (const item of visible.value) {
      let group = groups.get(item.floorCode);
      if (!group) {
        group = { code: item.floorCode, name: item.floorName, items: [] };
        groups.set(item.floorCode, group);
      }
      group.items.push(item);
    }
    return [...groups.values()];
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
    vehicle.value = null;
    shipment.value = null;
    replacement.value = null;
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

  async function scanSite(code: string, current: Current) {
    const result = await api.getOptions(code);
    if (!current()) return;
    checkOptions(result, code);
    // The site owns this list. Scanning a vehicle only changes the task's vehicle and version.
    vehicle.value = result.object ?? null;
    options.value = result;
    issue.value = '';
    if (!result.eligibility.allowed) issue.value = result.eligibility.reason!;
    else if (!result.destinations.length) issue.value = '当前起点没有可达的空闲目标地标';
    if (issue.value) notify(issue.value, true);
    setSearch('');
  }
  async function scan(raw: string) {
    if (disabled.value || !active) return;
    const code = raw.trim();
    if (!validCode(code)) {
      notify('请输入有效编码（最多128个字符）', true);
      return;
    }
    await run(async current => {
      if (!site.value) return scanSite(code, current);
      if (code === site.value) throw new Error('请扫描料车，如需更换起始库位请先清空页面');
      const result = await locations.getContainer(code);
      if (!current()) return;
      checkVehicle(result, code);
      if (vehicle.value && vehicle.value.containerCode !== code) replacement.value = result.container;
      else vehicle.value = result.container;
    });
  }
  function cancelReplacement() { if (active) replacement.value = null; }
  function confirmReplacement() {
    if (!active || busy.value || !replacement.value) return;
    vehicle.value = replacement.value;
    replacement.value = null;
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
        throw error;
      }
    });
  }
  async function submit(location: LocationCandidate) {
    const source = options.value;
    const car = vehicle.value;
    if (!active || disabled.value || !source || !car || !location || !visible.value.includes(location) ||
      expandedFloor.value !== location.floorCode) return;
    const shippingNo = shipment.value?.vehicleCode === car.containerCode ? shipment.value.shippingNo : undefined;
    await send({
      requestId: requestId(), object: { containerType: 'VEHICLE', containerCode: car.containerCode },
      version: car.version, vendor: source.vendor, taskType: source.taskType, originLocationCode: site.value,
      destinationMode: 'SPECIFIED', destinationLocationCode: location.locationCode, ...(shippingNo ? { shippingNo } : {})
    });
  }
  async function retry() {
    if (!active || busy.value) return;
    if (pending.value) await send(pending.value);
  }
  return {
    options, vehicle, site, paired, shipment, setShipment, hint, replacement, pending, issue, notice, busy, disabled,
    candidates, visible, floors, expandedFloor, search, filter, toggleFloor, notify, clear, pause, resume, dispose,
    scan, cancelReplacement, confirmReplacement, submit, retry
  };
}
