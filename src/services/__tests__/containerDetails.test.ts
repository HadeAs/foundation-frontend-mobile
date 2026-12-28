import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { containerDetailsApi, type BoxDetails } from '../containerDetails';
import { useVehicleLoadSummary } from '../../composables/useVehicleLoadSummary';
import BoxQuery from '../../pages/box-query/index.vue';
import ScanInput from '../../components/ScanInput.vue';
import { seedTestSession } from './helpers/authSession';
import { locationBindingApi } from '../locationBinding';
import { warehouseApplicationApi } from '../warehouseApplication';

const hooks = vi.hoisted(() => ({ show: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({ onShow: (fn: () => void) => hooks.show.push(fn), onHide: vi.fn() }));
const box = (boxCode: string): BoxDetails => ({ boxCode, version: 2, runtimeUsage: 'MATERIAL', contentState: 'LOADED',
  totalQuantity: 4, orderCount: 1, bindings: [{ bindingMode: 'BY_ORDER', materialCode: '00001', orderNo: '000002', quantity: 4 }] });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('查询新箱后忽略前一箱迟到结果，失败不显示历史明细', async () => {
  let resolve!: (result: BoxDetails) => void;
  vi.spyOn(containerDetailsApi, 'box').mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce(box('B2')).mockRejectedValueOnce(new Error('箱号不存在'));
  const page = mount(BoxQuery, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
  try {
    hooks.show.forEach(fn => fn());
    const scan = (value: string) => page.getComponent(ScanInput).vm.$emit('scan', value);
    scan('B1'); scan('B2'); await flushPromises();
    resolve(box('B1')); await flushPromises();
    expect(page.text()).not.toContain('B1');
    for (const text of ['B2', '未装车', '位置待核实', '按订单绑定', '00001 · —', '4 件']) expect(page.text()).toContain(text);
    scan('B3'); await flushPromises();
    expect(page.text()).not.toContain('B2'); expect(page.text()).toContain('箱号不存在');
  } finally { page.unmount(); }
});

it('按车号去重，过期车载汇总不会覆盖新车，失败可单独刷新', async () => {
  const flow = useVehicleLoadSummary();
  const data = { vehicleCode: 'V', loadedBoxCount: 3, totalMaterialQuantity: 17, orderCount: 1 };
  const summary = vi.spyOn(containerDetailsApi, 'summary').mockResolvedValueOnce({ ...data, vehicleCode: 'Old' })
    .mockRejectedValueOnce(new Error('暂不可用')).mockResolvedValue(data);
  await Promise.all([flow.refresh(['Old']), flow.refresh(['V', 'V'], true)]);
  expect(flow.rows.value).toEqual([{ vehicleCode: 'V', error: '暂不可用' }]);
  await flow.retry(); expect(summary).toHaveBeenCalledTimes(3);
  expect(flow.rows.value[0].result).toEqual(data); expect(flow.completed.value).toBe(true);
});

it('同一料车连续录入多个库位只查一次汇总，写入成功后重新查询', async () => {
  const flow = useVehicleLoadSummary();
  const summary = vi.spyOn(containerDetailsApi, 'summary').mockImplementation(async vehicleCode =>
    ({ vehicleCode, loadedBoxCount: 2, totalMaterialQuantity: 4, orderCount: 1 }));
  flow.syncSlots(['V1']);
  flow.syncSlots(['V1', 'V1']);
  flow.syncSlots(['V1', 'V1', 'V2']);
  flow.syncSlots(['V1', 'V2']);
  await flushPromises();
  expect(summary.mock.calls).toEqual([['V1'], ['V2']]);
  expect(flow.rows.value.map(row => row.result?.vehicleCode)).toEqual(['V1', 'V2']);
  await flow.refresh(['V1', 'V2'], true);
  expect(summary).toHaveBeenCalledTimes(4);
});

it('四个新增接口使用现有业务前缀、原始字符串和规定的请求体，保留错误 traceId', async () => {
  const storage = new Map<string, unknown>();
  const requests: UniNamespace.RequestOptions[] = [];
  const results = [box('001'), { vehicleCode: '002', loadedBoxCount: 1, totalMaterialQuantity: 4, orderCount: 1 }, {},
    { requestId: 'r2', applicationNo: 'JK-02', sapDocumentNos: ['SAP-02'] }];
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    request: (input: UniNamespace.RequestOptions) => {
      requests.push(input);
      const data = results.shift();
      input.success?.({ statusCode: data ? 200 : 503, data: data ? { code: 0, data } : { message: '不可用', traceId: 't1' }, header: {}, cookies: [] });
    } });
  seedTestSession();
  await containerDetailsApi.box('001');
  await containerDetailsApi.summary('002');
  const move = { requestId: 'r1', vehicleCode: '002', vehicleVersion: 1, locationCode: '003', version: 2, previousLocationCode: '004' };
  await locationBindingApi.rebind(move);
  const input = { requestId: 'r2', boxes: [{ boxCode: '001', version: 2 }] };
  await warehouseApplicationApi.submitBatch(input);
  expect(requests.map(r => [r.method, new URL(r.url).pathname, r.data])).toEqual([
    ['GET', '/api/v1/business/nari-logistics/boxes/details', { boxCode: '001' }],
    ['GET', '/api/v1/business/nari-logistics/vehicles/load-summary', { vehicleCode: '002' }],
    ['POST', '/api/v1/business/nari-logistics/locations/rebind-vehicle', move],
    ['POST', '/api/v1/business/nari-logistics/warehouse-applications/batch-submit', input]
  ]);
  await expect(containerDetailsApi.box('001')).rejects.toMatchObject({ message: '不可用', traceId: 't1' });
});
