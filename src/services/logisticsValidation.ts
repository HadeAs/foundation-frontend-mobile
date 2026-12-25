import type { ContainerCandidate, LocationContainer, LocationContainers, LocationSummary } from './locationBinding';
import type { CreateLogisticsRequest, LocationCandidate, SiteLogisticsOptions, TaskCreationResponse } from './logistics';
import type { Eligibility } from './panelPacking';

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

function validEligibility(value: Eligibility) {
  return typeof value?.allowed === 'boolean' && (value.allowed && value.reason === undefined || validReason(value.reason));
}

export function checkVehicle(data: ContainerCandidate, code: string) {
  if (data?.container?.containerType === 'BOX') throw new Error('暂不支持料箱运输，请扫描料车');
  if (!validVehicle(data?.container) || data.container.containerCode !== code || !validEligibility(data.eligibility))
    throw new Error('料车信息不完整或与扫码不符，请重新扫描');
  if (data.container.location) throw new Error(`料车已绑定 ${data.container.location.locationCode}，请核实后重扫`);
  if (!data.eligibility.allowed) throw new Error(data.eligibility.reason);
}

export function checkSite(data: LocationContainers, code: string) {
  if (!validLocation(data?.location) || data.location.locationCode !== code || !validVersion(data.version) ||
    typeof data.occupied !== 'boolean' || !validEligibility(data.eligibility) || !Array.isArray(data.relatedTasks))
    throw new Error('起始库位信息不完整或与扫码不符，请重新扫描');
  if (data.occupied || data.container) throw new Error('起始库位已占用，请核实后重扫');
  if (!data.eligibility.allowed) throw new Error(data.eligibility.reason);
  if (data.relatedTasks.length) throw new Error('起始库位存在关联任务，请先核实');
}

export function checkOptions(result: SiteLogisticsOptions, code: string) {
  if (result?.object?.containerCode === code) throw new Error('请先扫描起始库位，不能先扫料车或料箱');
  if (result?.object?.containerType === 'BOX') throw new Error('起始库位已绑定料箱，请扫描其他库位');
  if (!result || (result.object != null && !validVehicle(result.object)) ||
    !validLocation(result.origin) || !['STANDARD', 'HIKVISION'].includes(result.vendor) ||
    result.taskType !== 'GENERAL' || !Array.isArray(result.destinations) || !validEligibility(result.eligibility))
    throw new Error('物流任务信息不完整，请重新扫描起始库位');
  if (result.origin.locationCode !== code || (result.object?.location && result.object.location.locationCode !== code))
    throw new Error('起始库位与扫码信息不一致，请重新扫描起始库位');
  if (!result.eligibility.allowed) return;
  const floors = new Map<string, string>();
  const areas = new Map<string, string>();
  const codes = new Set<string>();
  for (const item of result.destinations) {
    const location = item?.location;
    if (!validLocation(location) || ![location.floorCode, location.floorName, location.areaCode, location.areaName].every(validCode) ||
      typeof item.recommended !== 'boolean' || codes.has(location.locationCode) || location.locationCode === code)
      throw new Error('目标地标层级或候选信息不完整，请重新扫描');
    const areaKey = JSON.stringify([location.floorCode, location.areaCode]);
    if (floors.has(location.floorCode) && floors.get(location.floorCode) !== location.floorName ||
      areas.has(areaKey) && areas.get(areaKey) !== location.areaName) throw new Error('目标地标层级信息不一致，请重新扫描');
    floors.set(location.floorCode, location.floorName);
    areas.set(areaKey, location.areaName);
    codes.add(location.locationCode);
  }
  const recommended = result.recommendedDestination;
  if (recommended !== undefined && (!validLocation(recommended) || !result.destinations.some(({ location }) =>
    ['locationCode', 'locationName', 'floorCode', 'floorName', 'areaCode', 'areaName'].every(key =>
      location[key as keyof LocationCandidate] === recommended[key as keyof LocationCandidate]))))
    throw new Error('推荐目标不在完整候选范围内，请重新扫描');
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
