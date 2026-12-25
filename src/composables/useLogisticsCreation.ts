import { computed, ref, shallowRef } from 'vue';
import { logisticsApi as api, type SiteLogisticsOptions, type LocationCandidate, type CreateLogisticsRequest } from '../services/logistics';
import { locationBindingApi as locations, type LocationContainer } from '../services/locationBinding';
import { checkOptions, checkSite, checkTaskReceipt, checkVehicle, validCode } from '../services/logisticsValidation';
import { ApiRequestError, requestId } from '../services/nariRequest';

type Current = () => boolean;
const message = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';

async function readVehicle(code: string) {
  const data = await locations.getContainer(code);
  checkVehicle(data, code);
  return data.container;
}

export function useLogisticsCreation() {
  const options = shallowRef<SiteLogisticsOptions | null>(null);
  const vehicle = shallowRef<LocationContainer | null>(null);
  const site = ref('');
  const shipment = shallowRef<{ vehicleCode: string; shippingNo: string } | null>(null);
  const replacement = shallowRef<LocationContainer | null>(null);
  const pending = shallowRef<CreateLogisticsRequest | null>(null);
  const busy = ref(false);
  const issue = ref('');
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const search = ref('');
  const expanded = ref<string[]>([]);
  const paired = computed(() => !!vehicle.value && !!site.value);
  const disabled = computed(() => busy.value || !!replacement.value || !!pending.value);
  const hint = computed(() => {
    if (pending.value) return '请先核实运输任务';
    if (!site.value) return '请扫描起始库位';
    return vehicle.value ? '可重扫新的料车' : '请补扫料车';
  });

  let generation = 0;
  let active = true;
  let manualVehicle = false;

  function setShipment(vehicleCode: string, shippingNo: string) {
    if (validCode(vehicleCode) && validCode(shippingNo)) shipment.value = { vehicleCode, shippingNo };
  }

  const candidates = computed(() => {
    if (!paired.value || pending.value || !options.value?.eligibility.allowed || issue.value) return [];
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
  function resetFilter() {
    search.value = '';
    expanded.value = floors.value.length ? [floors.value[0].code] : [];
  }
  function filter(value: string) {
    if (disabled.value || !active) return;
    search.value = value;
    expanded.value = floors.value.slice(0, value.trim() ? undefined : 1).map(group => group.code);
  }
  function toggleFloor(code: string) {
    if (disabled.value || !active) return;
    expanded.value = expanded.value.includes(code) ? expanded.value.filter(item => item !== code) : [...expanded.value, code];
  }
  function notify(text: string, error = false) { notice.value = { text, error }; }
  function reset() {
    generation++;
    options.value = null;
    vehicle.value = null;
    site.value = '';
    shipment.value = null;
    replacement.value = null;
    pending.value = null;
    busy.value = false;
    issue.value = '';
    manualVehicle = false;
    notice.value = null;
    resetFilter();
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

  function showTargets(result: SiteLogisticsOptions) {
    options.value = result;
    issue.value = '';
    if (!result.eligibility.allowed) issue.value = result.eligibility.reason!;
    else if (!result.destinations.length) issue.value = '当前起点没有可达的空闲目标地标';
    if (issue.value) notify(issue.value, true);
    resetFilter();
  }
  async function start(code: string, current: Current) {
    let result: SiteLogisticsOptions;
    try { result = await api.getOptions(code); }
    catch (error) {
      if (!current() || !(error instanceof ApiRequestError) || ![400, 404, 409].includes(error.statusCode)) throw error;
      // Keep a verified empty site even if the backend cannot yet supply its targets.
      // A vehicle scan must never be used to look up a substitute list.
      const location = await locations.getLocation(code).catch(() => { throw error; });
      if (!current()) return;
      checkSite(location, code);
      site.value = code;
      issue.value = error.message;
      throw error;
    }
    if (!current()) return;
    checkOptions(result, code);
    if (!result.object) {
      const location = await locations.getLocation(code);
      if (!current()) return;
      checkSite(location, code);
    }
    site.value = code;
    vehicle.value = result.object ?? null;
    showTargets(result);
  }

  async function reload(current: Current) {
    options.value = null;
    issue.value = '';
    try {
      const result = await api.getOptions(site.value);
      if (!current()) return;
      checkOptions(result, site.value);
      if (result.object && result.object.containerCode === vehicle.value?.containerCode) {
        vehicle.value = result.object;
      } else {
        if (!manualVehicle || !vehicle.value) throw new Error('车位关系已变化，请清空后重新扫描');
        const car = await readVehicle(vehicle.value.containerCode);
        if (!current()) return;
        vehicle.value = car;
      }
      showTargets(result);
    } catch (error) {
      if (current()) issue.value = message(error);
      throw error;
    }
  }
  function applyVehicle(car: LocationContainer) {
    vehicle.value = car;
    manualVehicle = true;
    if (options.value) showTargets(options.value);
  }
  async function scan(raw: string) {
    if (disabled.value || !active) return;
    const code = raw.trim();
    if (!validCode(code)) {
      notify('请输入有效编码（最多128个字符）', true);
      return;
    }
    await run(async current => {
      if (!site.value) return start(code, current);
      if (code === vehicle.value?.containerCode || code === site.value) throw new Error('与当前扫码信息相同，无需重复扫描');
      const car = await readVehicle(code);
      if (!current()) return;
      if (vehicle.value) replacement.value = car;
      else applyVehicle(car);
    });
  }
  function cancelReplacement() { if (active) replacement.value = null; }
  function confirmReplacement() {
    if (!active || busy.value || !replacement.value) return;
    applyVehicle(replacement.value);
    replacement.value = null;
  }
  async function refresh() {
    if (!paired.value || disabled.value) return;
    await run(reload);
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
        if (error instanceof ApiRequestError && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408) {
          pending.value = null;
          if (error.statusCode === 409) await reload(current);
          else issue.value = error.message;
        } else {
          pending.value = input;
        }
        throw error;
      }
    });
  }
  async function submit(location: LocationCandidate) {
    const source = options.value;
    const car = vehicle.value;
    if (!active || disabled.value || !source || !car || !location || !visible.value.includes(location) ||
      !expanded.value.includes(location.floorCode)) return;
    const shippingNo = shipment.value?.vehicleCode === car.containerCode ? shipment.value.shippingNo : undefined;
    await send({
      requestId: requestId(), object: { containerType: 'VEHICLE', containerCode: car.containerCode },
      version: car.version, vendor: source.vendor, taskType: source.taskType, originLocationCode: site.value,
      destinationMode: 'SPECIFIED', destinationLocationCode: location.locationCode, ...(shippingNo ? { shippingNo } : {})
    });
  }
  async function retry() {
    if (active && !busy.value && pending.value) await send(pending.value);
  }
  return {
    options, vehicle, site, paired, shipment, setShipment, hint, replacement, pending, issue, notice, busy, disabled,
    candidates, visible, floors, expanded, search, filter, toggleFloor, notify, clear, pause, resume, dispose,
    scan, cancelReplacement, confirmReplacement, refresh, submit, retry
  };
}
