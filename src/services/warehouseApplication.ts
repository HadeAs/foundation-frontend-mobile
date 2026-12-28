import { request, requestId } from './nariRequest';
import { applicationEvent, classifyApplicationRecord, validApplicationReceipt, type ApplicationProof } from './warehouseApplicationResult';
import type { LocationContainer, ContainerRef } from './locationBinding';
import type { Eligibility } from './panelPacking';
import type { MaterialLine } from './vehicleLoading';

export interface BoxContents { boxCode: string; version: number; materialQuantity: number; materials: MaterialLine[] }
export interface ApplicationObject {
  scanType: 'VEHICLE' | 'BOX';
  scanCode: string;
  object: LocationContainer;
  boxes: BoxContents[];
  totalMaterialQuantity: number;
  eligibility: Eligibility;
}
export interface BoxMaterials {
  box: LocationContainer;
  sourceSystem: 'LES' | 'WMS';
  materials: MaterialLine[];
  totalQuantity: number;
}
export interface ApplicationReceipt {
  requestId: string;
  applicationNo: string;
  sapDocumentNos: string[];
  wmsPendingCreated: boolean;
  processedTime: string;
}
export interface BatchApplication {
  requestId: string;
  boxes: { boxCode: string; version: number }[];
}
export const singleEndpoint = '/api/v1/business/nari-logistics/warehouse-applications/submit';
export const batchEndpoint = '/api/v1/business/nari-logistics/warehouse-applications/batch-submit';

function submitApplication(path: string, data: Record<string, unknown> & { requestId: string }) {
  return request<ApplicationProof>(path, 'POST', data, {
    requireHttp200: true, validateData: value => validApplicationReceipt(value, data.requestId)
  });
}

export const warehouseApplicationApi = {
  submitBatch: (input: BatchApplication) => submitApplication(batchEndpoint, { requestId: input.requestId, boxes: input.boxes }),
  getObject: (scanCode: string) => request<ApplicationObject>('/warehouse-applications/objects', 'GET', { scanCode }),
  getMaterials: (boxCode: string) => request<BoxMaterials>('/boxes/materials', 'GET', { boxCode, context: 'WAREHOUSE_APPLICATION' }),
  submit: (object: ContainerRef, version: number, id = requestId()) =>
    submitApplication(singleEndpoint, { requestId: id, object, version }),
  async verify(requestId: string) {
    const data = await request<unknown>('/api/v1/business/nari-operation-record', 'GET',
      { requestId, eventType: applicationEvent, page: 1, size: 2 }, { requireHttp200: true });
    return classifyApplicationRecord(data, requestId);
  }
};
