import { request } from './nariRequest';
import type { ContainerRef, LocationContainer, LocationSummary } from './locationBinding';
import type { Eligibility } from './panelPacking';

export interface LocationCandidate extends LocationSummary {
  floorCode: string; floorName: string; areaCode: string; areaName: string;
  storageCode?: string; storageName?: string;
}
export interface DestinationLocation extends LocationCandidate { storageCode: string; storageName: string }
export interface LogisticsOptions {
  requiresVehicleScan: boolean;
  bindingSnapshot?: string;
  object: LocationContainer;
  origin: LocationSummary;
  vendor: 'STANDARD' | 'HIKVISION';
  taskType: 'GENERAL';
  destinations: { location: DestinationLocation; recommended: boolean }[];
  recommendedDestination?: DestinationLocation;
  eligibility: Eligibility;
  returnLineSideEligibility: { allowed: true; reason: null } | { allowed: false; reason: string };
}
// An empty origin can supply destinations before the operator scans its vehicle.
export type SiteLogisticsOptions = Omit<LogisticsOptions, 'object'> & { object?: LocationContainer | null };
export interface CreateLogisticsRequest {
  requestId: string;
  object: ContainerRef;
  version: number;
  vendor: LogisticsOptions['vendor'];
  taskType: LogisticsOptions['taskType'];
  originLocationCode: string;
  destinationMode: 'SPECIFIED';
  destinationLocationCode: string;
  shippingNo?: string;
  bindingSnapshot?: string;
}
export interface LogisticsTask {
  taskId: string; taskNo: string; version: number;
  vendor: LogisticsOptions['vendor']; taskType: LogisticsOptions['taskType'];
  container: LocationContainer; origin: LocationSummary; destination: LocationSummary;
  agvCode?: string; agvName?: string;
  status: 'QUEUED' | 'DISPATCHING' | 'ACCEPTED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';
  statusName: string; triggerMode: string; createdTime: string;
}
export interface TaskCreationResponse { requestId: string; task: LogisticsTask }
export const logisticsApi = {
  getOptions: (scanCode: string, vehicleCode?: string) =>
    request<SiteLogisticsOptions>('/logistics/options', 'GET', vehicleCode ? { scanCode, vehicleCode } : { scanCode }),
  create: (data: CreateLogisticsRequest) => request<TaskCreationResponse>('/logistics/tasks', 'POST', { ...data })
};
export function locationPath(location: LocationCandidate, byStorage = false): string {
  return `${location.floorName} / ${byStorage ? location.storageName : location.areaName} / ${location.locationName}`;
}
