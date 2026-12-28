import { request } from './nariRequest';
import type { LocationContainer } from './locationBinding';

export interface ReceivingProgress {
  version: number;
  object: LocationContainer;
  status: string;
  statusName: string;
  createdTime: string;
  totalBoxCount: number;
  receivedBoxCount: number;
}
export interface PendingApplication extends ReceivingProgress {
  applicationId: string;
  applicationNo: string;
}
export interface ReceivingTaskPage<T = PendingApplication> {
  records: T[];
  total: number;
  size: number;
  current: number;
  pages: number;
}
export interface PendingFilters { vehicleCode?: string; locationCode?: string }
export interface ApplicationMaterialSummary { materialCode: string; orderNo: string; quantity: number }
const detailPageSize = 100;
export interface NotShelvingItem { applicationId: string; version: number; boxDetailIds?: string[] }
export interface NotShelvingBox { warehouseRecordBoxId: string; boxCode?: string; selectable: boolean; reason?: string }
export interface NotShelvingOptions {
  applicationId: string; applicationNo: string; version: number; boxes: NotShelvingBox[];
}
export interface NotShelvingSubmission { requestId: string; items: NotShelvingItem[]; reason: string }
export interface NotShelvingReceipt {
  requestId?: string;
  affectedApplicationCount?: number;
  affectedBoxCount?: number;
  items?: { applicationId: string; affectedBoxCount?: number }[];
}
export const pendingReceivingApi = {
  query: (filters: PendingFilters, page: number) =>
    request<ReceivingTaskPage>('/receiving/pending-tasks', 'GET', { ...filters, page, size: 20 }),
  details: async (applicationId: string, page: number) => {
    const data = await request<ReceivingTaskPage<ApplicationMaterialSummary>>(
      '/api/v1/business/nari-warehouse-record-box', 'GET',
      { warehouseRecordId: applicationId, page, size: detailPageSize, sortBy: 'id', sortOrder: 'ASC' }
    );
    if (data.current !== page || data.size !== detailPageSize || !Number.isSafeInteger(data.total) || data.total < 0 ||
      data.pages !== Math.ceil(data.total / detailPageSize) || !Array.isArray(data.records) ||
      data.records.length !== Math.min(detailPageSize, Math.max(0, data.total - (page - 1) * detailPageSize))) {
      throw new Error('申请明细分页异常，请重新查询');
    }
    return data;
  },
  options: (applicationId: string) =>
    request<NotShelvingOptions>('/receiving/not-shelving/options', 'GET', { applicationId }),
  notShelve: ({ requestId, items, reason }: NotShelvingSubmission) => items.length === 1
    ? request<NotShelvingReceipt>('/receiving/not-shelving', 'POST', { requestId, ...items[0], reason })
    : request<NotShelvingReceipt>('/receiving/not-shelving/batch', 'POST', { requestId, items, reason })
};

export function isBoxDetailId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

type PendingBoxScope = Pick<PendingApplication, 'applicationId' | 'version' | 'totalBoxCount' | 'receivedBoxCount'> & { applicationNo?: string };

export async function pendingBoxOptions(app: PendingBoxScope): Promise<NotShelvingBox[]> {
  const result = await pendingReceivingApi.options(app.applicationId);
  if (!result || result.applicationId !== app.applicationId || (app.applicationNo != null && result.applicationNo !== app.applicationNo) || result.version !== app.version) {
    throw new Error('申请已变化，请刷新清单后重新选箱');
  }
  if (!Array.isArray(result.boxes) || result.boxes.length > app.totalBoxCount - app.receivedBoxCount ||
    !result.boxes.every(box => box && isBoxDetailId(box.warehouseRecordBoxId) && typeof box.selectable === 'boolean' &&
      (box.boxCode == null || typeof box.boxCode === 'string') && (box.reason == null || typeof box.reason === 'string')) ||
    new Set(result.boxes.map(box => box.warehouseRecordBoxId)).size !== result.boxes.length) {
    throw new Error('待接收箱明细异常，请刷新后重试');
  }
  return result.boxes;
}

export function displayTaskTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
