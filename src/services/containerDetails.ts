import { request } from './nariRequest';
import type { Binding, ContentState } from './panelPacking';

export interface BoxDetails {
  boxCode: string;
  version: number;
  contentState: ContentState;
  runtimeUsage: 'MATERIAL' | 'FIXTURE';
  vehicleCode?: string;
  locationCode?: string;
  locationName?: string;
  totalQuantity: number;
  orderCount: number;
  bindings: Pick<Binding, 'bindingMode' | 'panelCode' | 'materialCode' | 'materialName' | 'quantity' | 'orderNo'>[];
}
export interface LoadSummary {
  vehicleCode: string;
  loadedBoxCount: number;
  totalMaterialQuantity: number;
  orderCount: number;
}
const text = (v: unknown) => typeof v === 'string' && !!v.trim();
const count = (v: number) => Number.isSafeInteger(v) && v >= 0;

export const containerDetailsApi = {
  async box(boxCode: string) {
    const data = await request<BoxDetails>('/boxes/details', 'GET', { boxCode });
    if (data?.boxCode !== boxCode || !count(data.version) || !data.version ||
        !['EMPTY', 'LOADED', 'UNKNOWN'].includes(data.contentState) || !['MATERIAL', 'FIXTURE'].includes(data.runtimeUsage) ||
        data.vehicleCode != null && !text(data.vehicleCode) || !Array.isArray(data.bindings) ||
        data.bindings.some(row => !row || !text(row.materialCode) || !count(row.quantity) || !row.quantity ||
          (row.bindingMode === 'BY_CODE' ? !text(row.panelCode) : row.bindingMode !== 'BY_ORDER')) ||
        data.totalQuantity !== data.bindings.reduce((sum, row) => sum + row.quantity, 0) ||
        data.orderCount !== new Set(data.bindings.map(row => row.orderNo).filter(text)).size)
      throw new Error('料箱明细或汇总信息不一致，请重新扫描');
    return data;
  },
  async summary(vehicleCode: string) {
    const data = await request<LoadSummary>('/vehicles/load-summary', 'GET', { vehicleCode });
    if (data?.vehicleCode !== vehicleCode || ![data.loadedBoxCount, data.totalMaterialQuantity, data.orderCount].every(count))
      throw new Error('料车汇总信息不完整，请刷新');
    return data;
  }
};
