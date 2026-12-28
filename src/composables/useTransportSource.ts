import { computed, shallowRef } from 'vue';
import { locationBindingApi, type LocationContainer } from '../services/locationBinding';
import { checkOptions, validVehicle, type RouteOptions } from '../services/logisticsValidation';
import { ApiRequestError } from '../services/nariRequest';

type Current = () => boolean;
export type TransportSource<T extends RouteOptions> =
  | { options: T; mode: 'site' | 'vehicle' | 'pair' }
  | { options: null; mode: 'vehicle'; vehicle: LocationContainer };

function sourceVehicle<T extends RouteOptions>(source: TransportSource<T>) {
  return 'vehicle' in source ? source.vehicle : source.options.object ?? null;
}

// A container lookup identifies the barcode only. Dispatch eligibility comes from the corresponding options endpoint.
async function identifyVehicle(code: string) {
  const candidate = await locationBindingApi.getContainer(code).catch(error => {
    if (error instanceof ApiRequestError && error.statusCode === 404) return null;
    throw error;
  });
  if (candidate === null) return null;
  const car = candidate?.container;
  if (car?.containerType === 'BOX') throw new Error('请扫描起始库位或料车，不能扫描料箱');
  if (!validVehicle(car) || car.containerCode !== code) throw new Error('料车信息不完整或与扫码不符，请重新扫描');
  return car;
}

// Both menus read the same kinds of codes, but use their own options endpoint and submit rules.
export function useTransportSource<T extends RouteOptions>(
  api: { getOptions(code: string, vehicleCode?: string): Promise<T> },
  kind: 'logistics' | 'warehouse'
) {
  type Source = TransportSource<T>;
  const source = shallowRef<Source | null>(null);
  const options = computed(() => source.value?.options ?? null);
  const vehicle = computed(() => source.value && sourceVehicle(source.value));
  const site = computed(() => options.value?.origin.locationCode ?? '');
  const proposed = shallowRef<Source | null>(null);
  const replacement = computed(() => {
    if (!proposed.value) return null;
    const nextSite = proposed.value.options?.origin.locationCode ?? '';
    return { site: nextSite, vehicle: sourceVehicle(proposed.value), changingSite: !!site.value && nextSite !== site.value };
  });

  function validate(result: T, origin: string, car?: string) {
    if (kind === 'warehouse' && result?.object?.containerType === 'BOX')
      throw new Error('当前位置绑定的是料箱，不允许缴库发起');
    checkOptions(result, origin, car);
  }

  async function queryFirst(code: string, current: Current, expectVehicle: boolean, identified?: LocationContainer): Promise<Source> {
    let result: T;
    try {
      result = await api.getOptions(code);
    } catch (error) {
      // An unlocated vehicle cannot supply the required origin of an options response.
      if (!current() || !(error instanceof ApiRequestError) || ![400, 404, 409, 422].includes(error.statusCode)) throw error;
      const car = identified ?? await identifyVehicle(code);
      if (!car || car.location) throw error;
      return { options: null, mode: 'vehicle', vehicle: car };
    }
    if (result?.object?.containerType === 'BOX' && result.object.containerCode === code)
      throw new Error('请扫描起始库位或料车，不能扫描料箱');
    const scannedVehicle = result?.object?.containerType === 'VEHICLE' && result.object.containerCode === code;
    if (expectVehicle && !scannedVehicle) {
      if (source.value) throw new Error('返回的料车与扫码不一致，请重新扫描');
      throw new Error(kind === 'warehouse' ? '返回的料车与本次缴库申请不一致，请核实后重新扫描' : '返回的料车与发货料车不一致，请核实后重新扫描');
    }
    if (scannedVehicle && (!result.origin || result.origin.locationCode === code))
      throw new Error('料车起始库位信息不完整，请重新扫描');
    validate(result, scannedVehicle ? result.origin.locationCode : code);
    return { options: result, mode: scannedVehicle ? 'vehicle' : 'site' };
  }

  async function querySite(origin: string, car?: string): Promise<Source> {
    const result = car ? await api.getOptions(origin, car) : await api.getOptions(origin);
    validate(result, origin, car);
    return { options: result, mode: car ? 'pair' : 'site' };
  }

  async function resolveScan(code: string, current: Current, expectVehicle = false): Promise<Source | undefined> {
    const previous = source.value;
    if (!previous) return queryFirst(code, current, expectVehicle);
    const origin = site.value;
    const car = vehicle.value?.containerCode;
    // Only a vehicle explicitly scanned or passed by the preceding operation follows a site change.
    const keepCar = previous.mode === 'site' ? undefined : car;
    if (code === origin) return querySite(code, keepCar);
    if (code === car) return origin ? querySite(origin, code) : queryFirst(code, current, true);
    const scanned = await identifyVehicle(code);
    if (!current()) return;
    if (!scanned) return querySite(code, keepCar);
    if (origin) return querySite(origin, code);
    return queryFirst(code, current, true, scanned);
  }

  function needsConfirmation(next: Source) {
    return (!!site.value && next.options?.origin.locationCode !== site.value) ||
      (!!vehicle.value && sourceVehicle(next)?.containerCode !== vehicle.value.containerCode);
  }
  function accept(next: Source | null) {
    source.value = next;
    proposed.value = null;
  }

  return { source, site, vehicle, options, proposed, replacement, resolveScan, needsConfirmation, accept };
}
