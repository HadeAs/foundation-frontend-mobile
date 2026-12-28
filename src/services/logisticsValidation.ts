import type { LocationContainer, LocationSummary } from './locationBinding';
import type { CreateLogisticsRequest, DestinationLocation, LocationCandidate, LogisticsOptions, SiteLogisticsOptions, TaskCreationResponse } from './logistics';

export const validCode = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 128;
const validReason = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 500;
const optionalText = (v: unknown) => v === undefined || validCode(v);
const validVersion = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2147483647;

function validLocation(value: LocationSummary | undefined) {
  return !!value && validCode(value.locationCode) && validCode(value.locationName) &&
    [value.locationType, value.floorCode, value.floorName, value.areaCode, value.areaName].every(optionalText);
}

function validVehicle(value: LocationContainer | undefined) {
  return value?.containerType === 'VEHICLE' && validCode(value.containerCode) && validVersion(value.version) && optionalText(value.containerName) &&
    (value.contentState === undefined || ['UNKNOWN', 'EMPTY', 'LOADED'].includes(value.contentState)) &&
    (value.runtimeUsage === undefined || ['MATERIAL', 'FIXTURE'].includes(value.runtimeUsage)) &&
    (value.location === undefined || validLocation(value.location));
}

type RouteOptions = Omit<SiteLogisticsOptions, 'returnLineSideEligibility'>;

// The returned vehicle may still occupy a different site until task creation commits.
export function checkOptions(result: RouteOptions, code: string, vehicleCode?: string, fromApplication = false) {
  if (result?.object?.containerType === 'BOX') throw new Error('起始库位已绑定料箱，请扫描其他库位');
  if (!fromApplication && result?.object?.containerCode === code) throw new Error('请先扫描起始库位，不能先扫料车或料箱');
  if (!result || !validLocation(result.origin) || !['STANDARD', 'HIKVISION'].includes(result.vendor) ||
      result.taskType !== 'GENERAL' || !Array.isArray(result.destinations) || typeof result.requiresVehicleScan !== 'boolean' ||
      typeof result.eligibility?.allowed !== 'boolean' ||
      (result.eligibility.reason !== undefined && !validReason(result.eligibility.reason)) ||
      (!result.eligibility.allowed && !result.requiresVehicleScan && !result.eligibility.reason))
    throw new Error('物流任务信息不完整，请重新扫描起始库位');
  const { object, origin, bindingSnapshot } = result;
  if (fromApplication) {
    if (object?.containerCode !== code || origin.locationCode === code)
      throw new Error('返回的料车与本次缴库申请不一致，请核实后重新扫描');
  } else if (origin.locationCode !== code) {
    throw new Error('起始库位与扫码信息不一致，请重新扫描起始库位');
  }
  if (result.requiresVehicleScan) {
    if (object != null || vehicleCode || fromApplication)
      throw new Error('待补扫状态与起始库位或料车不一致，请重新扫描');
  } else if (!object || !validVehicle(object) || (vehicleCode && object.containerCode !== vehicleCode) ||
      (!vehicleCode && object.location && object.location.locationCode !== origin.locationCode)) {
    throw new Error('料车信息不完整或与扫码不符，请重新扫描');
  }
  if ((vehicleCode || bindingSnapshot !== undefined) &&
      (typeof bindingSnapshot !== 'string' || bindingSnapshot.length !== 64 || !bindingSnapshot.trim()))
    throw new Error('车位关系快照缺失或无效，请重新扫描料车');
  if (!result.eligibility.allowed && !result.requiresVehicleScan) return;
  checkDestinations(result.destinations, origin.locationCode);
  const recommended = result.recommendedDestination;
  if (recommended !== undefined && !result.destinations.some(({ location }) => sameDestination(location, recommended)))
    throw new Error('推荐目标不在完整候选范围内，请重新扫描');
}

export function sameDestination(left: DestinationLocation, right: LocationCandidate) {
  return validLocation(right) && left.locationCode === right.locationCode && left.locationName === right.locationName &&
    left.floorCode === right.floorCode && left.floorName === right.floorName &&
    left.storageCode === right.storageCode && left.storageName === right.storageName &&
    left.areaCode === right.areaCode && left.areaName === right.areaName;
}

export function checkDestinations(items: LogisticsOptions['destinations'], originCode?: string) {
  const floors = new Map<string, string>();
  const storages = new Map<string, string>();
  const areas = new Map<string, string>();
  const codes = new Set<string>();
  for (const item of items) {
    const location = item?.location;
    if (!validLocation(location) || ![location.floorCode, location.floorName, location.storageCode, location.storageName,
      location.areaCode, location.areaName].every(validCode) || typeof item.recommended !== 'boolean' ||
      codes.has(location.locationCode) || location.locationCode === originCode)
      throw new Error('目标地标层级或候选信息不完整，请重新扫描');
    const storageKey = JSON.stringify([location.floorCode, location.storageCode]);
    const areaKey = JSON.stringify([location.floorCode, location.areaCode]);
    if (floors.has(location.floorCode) && floors.get(location.floorCode) !== location.floorName ||
      areas.has(areaKey) && areas.get(areaKey) !== location.areaName ||
      storages.has(storageKey) && storages.get(storageKey) !== location.storageName)
      throw new Error('目标地标层级信息不一致，请重新扫描');
    floors.set(location.floorCode, location.floorName);
    areas.set(areaKey, location.areaName);
    storages.set(storageKey, location.storageName);
    codes.add(location.locationCode);
  }
}

export function checkTaskReceipt(result: TaskCreationResponse, input: CreateLogisticsRequest) {
  const task = result?.task;
  if (!result || 'resultType' in result || result.requestId !== input.requestId || !task || !validCode(task.taskNo) || typeof task.taskId !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(task.taskId) || !validVersion(task.version) || task.vendor !== input.vendor || task.taskType !== input.taskType ||
    !validVehicle(task.container) || task.container.version < input.version || task.container.containerCode !== input.object.containerCode ||
    !validLocation(task.origin) || task.origin.locationCode !== input.originLocationCode || !validLocation(task.destination) ||
    task.destination.locationCode !== input.destinationLocationCode ||
    !['QUEUED', 'DISPATCHING', 'ACCEPTED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(task.status) ||
    !validCode(task.statusName) || !validCode(task.triggerMode) || typeof task.createdTime !== 'string' || !Number.isFinite(Date.parse(task.createdTime)))
    throw new Error('运输任务创建结果不完整，请核实后重试原请求');
}
