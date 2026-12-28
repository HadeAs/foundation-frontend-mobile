import { request } from './nariRequest';
import type { ContainerRef, LocationContainer, LocationSummary } from './locationBinding';
import type { ReceivingProgress } from './pendingReceiving';
import type { Eligibility } from './panelPacking';
import type { BoxContents, BoxMaterials } from './warehouseApplication';

export type ReceivingIdentity = { applicationId: string; taskId?: never } | { taskId: string; applicationId?: never };
export interface ReceivingTask extends ReceivingProgress {
  applicationId?: string;
  applicationNo?: string;
  taskId?: string;
  taskNo?: string;
  location?: LocationSummary;
  eligibility: Eligibility;
}
export function isReceivingId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
}
export function receivingIdentity(value: { applicationId?: string; taskId?: string }): ReceivingIdentity | null {
  if (isReceivingId(value.applicationId) && value.taskId == null) return { applicationId: value.applicationId };
  if (isReceivingId(value.taskId) && value.applicationId == null) return { taskId: value.taskId };
  return null;
}
export interface ReceivingResult {
  object: LocationContainer;
  task?: ReceivingTask;
  boxes: BoxContents[];
  totalMaterialQuantity: number;
}
export interface ReceivingApplicationChoice { applicationId: string; applicationNo: string }
export interface ReceivingApplicationBox extends BoxContents {
  warehouseRecordBoxId: string;
  status: 'PENDING' | 'RECEIVED' | 'NOT_SHELVED';
}
export interface ReceivingApplicationScan extends ReceivingResult {
  applicationChoices?: ReceivingApplicationChoice[];
  boxes: ReceivingApplicationBox[];
  pendingBoxDetailIds?: string[];
  pendingBoxCount?: number;
  pendingMaterialQuantity?: number;
}
export type ReceivingRequest = {
  requestId: string;
  version: number;
  object: ContainerRef;
  remark?: string;
} & ({ applicationId: string; taskId?: never; pendingBoxDetailIds?: string[] } |
  { taskId: string; applicationId?: never; pendingBoxDetailIds?: never });
export interface ClearWmsRequest { requestId: string; taskId: string; version: number; object: ContainerRef }
export interface ReceivingReceipt { requestId: string; affectedCount: number; processedTime: string }
export type ReceivingOperationReceipt = ReceivingReceipt & ReceivingIdentity & { object: ContainerRef; version: number };
export interface ReleaseInput { requestId: string; receivingRequestId: string }
export interface ReleaseVehicle { vehicleCode: string; locationCode: string; status: 'RELEASED' | 'WAITING_BOXES' | 'RETAINED' }
interface ReleaseReceipt extends ReleaseInput { vehicles: ReleaseVehicle[] }
export const receivingApi = {
  scanApplication: (scanCode: string, applicationId?: string) => request<ReceivingApplicationScan>('/receiving/tasks', 'GET', {
    scanCode, scope: 'APPLICATION', ...(applicationId ? { applicationId } : {})
  }, { requireHttp200: true }),
  // Delivered transport tasks have a separate identity. Never combine a taskId with application scope.
  query: (scanCode: string, taskId?: string) => request<ReceivingResult>('/receiving/tasks', 'GET', {
    scanCode, ...(taskId ? { taskId } : {})
  }),
  releaseVehicles: (input: ReleaseInput) => request<ReleaseReceipt>('/receiving/confirm-vehicle-release', 'POST', { ...input }),
  getMaterials: (boxCode: string) => request<BoxMaterials>('/boxes/materials', 'GET', { boxCode, context: 'RECEIVING' }),
  confirm: (input: ReceivingRequest) => request<ReceivingOperationReceipt>('/receiving/confirm', 'POST', { ...input }, { requireHttp200: true }),
  clearWms: (input: ClearWmsRequest) => request<ReceivingReceipt>('/receiving/clear-wms-bindings', 'POST', { ...input })
};
