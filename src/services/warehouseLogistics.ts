import { request } from './nariRequest';
import type { LogisticsOptions, TaskCreationResponse } from './logistics';
import type { BoxContents, BoxMaterials } from './warehouseApplication';
import type { ContainerRef } from './locationBinding';

export interface WarehouseLogisticsOptions extends Omit<LogisticsOptions, 'returnLineSideEligibility'> {
  boxes: BoxContents[];
  totalMaterialQuantity: number;
}
// 仅已核实无车的库位允许先取得路线，等待员工补扫载具。
export type WarehouseSiteOptions = Omit<WarehouseLogisticsOptions, 'object'> & { object?: WarehouseLogisticsOptions['object'] | null };
export interface WarehouseLogisticsRequest {
  requestId: string; scanType: 'VEHICLE' | 'LOCATION'; scanCode: string;
  object: ContainerRef; version: number; destinationLocationCode: string; bindingSnapshot?: string;
}
export const warehouseLogisticsApi = {
  getOptions: (scanCode: string, vehicleCode?: string) =>
    request<WarehouseSiteOptions>('/warehouse-logistics/options', 'GET', vehicleCode ? { scanCode, vehicleCode } : { scanCode }),
  getMaterials: (boxCode: string) => request<BoxMaterials>('/boxes/materials', 'GET', { boxCode, context: 'WAREHOUSE_LOGISTICS' }),
  create: (input: WarehouseLogisticsRequest) => request<TaskCreationResponse>('/warehouse-logistics/tasks', 'POST', { ...input })
};
