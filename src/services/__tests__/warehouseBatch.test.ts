import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWarehouseApplication as open } from '../../composables/useWarehouseApplication';
import { usePendingSubmission } from '../../composables/usePendingSubmission';
import { validBatch } from '../warehouseBatch';
import { warehouseApplicationApi as api, type ApplicationObject } from '../warehouseApplication';
import { panelPackingApi } from '../panelPacking';
import { ApiRequestError } from '../nariRequest';
import { seedTestSession } from './helpers/authSession';

function box(code: string, panels = ['P-' + code], version = 1): ApplicationObject {
  return {
    scanCode: code, scanType: 'BOX', object: { containerType: 'BOX', containerCode: code, version, runtimeUsage: 'MATERIAL' },
    eligibility: { allowed: true }, totalMaterialQuantity: panels.length,
    boxes: [{ boxCode: code, version, materialQuantity: panels.length, materials: panels.map(panelCode => ({
      lineType: 'PANEL', panelCode, quantity: 1, materialCode: 'MAT-1', orderNo: 'SO-1', materialBatch: '00001'
    })) }]
  };
}
const objects = new Map<string, ApplicationObject>();
beforeEach(() => {
  const storage = new Map<string, unknown>();
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: unknown) => storage.set(key, value) });
  seedTestSession();
  objects.clear();
  objects.set('A', box('A', ['P1', 'P2'], 4));
  objects.set('B', box('B', ['P3'], 7));
  objects.set('C', box('C'));
  vi.spyOn(api, 'getObject').mockImplementation(async code => {
    const row = objects.get(code);
    if (!row) throw new ApiRequestError('未识别的申请对象', 404);
    return structuredClone(row);
  });
  vi.spyOn(api, 'submitBatch').mockImplementation(async input => ({ requestId: input.requestId, applicationNo: 'JK-01',
    sapDocumentNos: ['SAP-1'], wmsPendingCreated: false, processedTime: new Date().toISOString() }));
  vi.spyOn(api, 'submit').mockImplementation(async (_target, _version, id) => ({ requestId: id }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function ready() {
  const flow = open();
  await flow.scan(' A '); await flow.scan('B');
  return flow;
}

describe('缴库申请连续扫箱', () => {
  it('只读已绑定的物料，重扫去重，跨箱汇总，按首次扫描顺序一次提交', async () => {
    const bind = vi.spyOn(panelPackingApi, 'bind');
    const panel = vi.spyOn(panelPackingApi, 'getPanel');
    const flow = await ready();
    const locate = vi.fn();
    await flow.scan('A', locate);
    expect(locate).toHaveBeenCalledWith(0);
    expect(api.getObject).toHaveBeenCalledTimes(2);
    expect(flow.totals.value).toEqual({ quantity: 3, orders: 1 });
    await flow.scan('MU-NOT-A-BOX');
    expect(flow.notice.value?.text).toBe('未识别的申请对象');
    expect(flow.boxes.value).toHaveLength(2);
    await Promise.all([flow.submit(), flow.submit()]);
    expect(api.submitBatch).toHaveBeenCalledOnce();
    expect(api.submitBatch).toHaveBeenCalledWith({ requestId: expect.any(String),
      boxes: [{ boxCode: 'A', version: 4 }, { boxCode: 'B', version: 7 }] });
    expect(api.submit).not.toHaveBeenCalled();
    expect(panel).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
    expect(flow.boxes.value).toHaveLength(0);
    expect(flow.completedVehicle.value).toBeNull();
    expect(flow.notice.value?.text).toContain('JK-01');
  });
  it('删至一箱恢复单箱订单与原接口，清空后不再携带之前的料箱', async () => {
    const flow = await ready();
    flow.removeBox('A');
    expect(flow.multiple.value).toBe(false);
    expect(flow.orders.value[0].boxes[0].boxCode).toBe('B');
    await flow.submit();
    expect(api.submit).toHaveBeenCalledWith({ containerType: 'BOX', containerCode: 'B' }, 7, expect.any(String));
    expect(api.submitBatch).not.toHaveBeenCalled();
    await flow.scan('A'); await flow.scan('B'); flow.clear(); await flow.scan('C');
    expect(flow.boxes.value.map(row => row.scanCode)).toEqual(['C']);
  });
  it('拒绝混入料车、无效箱、治具箱、数量箱或跨箱重复板件，保留已扫清单', async () => {
    const flow = await ready();
    const car = box('CAR');
    car.scanType = car.object.containerType = 'VEHICLE';
    const fixture = box('FIXTURE'); fixture.object.runtimeUsage = 'FIXTURE';
    const quantity = box('QTY');
    Object.assign(quantity.boxes[0].materials[0], { lineType: 'QUANTITY', panelCode: undefined });
    const denied = box('DENIED'); denied.eligibility = { allowed: false, reason: '料箱已装车' };
    for (const row of [car, fixture, quantity, box('DUP', ['P1']), box('EMPTY', []), denied]) {
      objects.set(row.scanCode, row);
      await flow.scan(row.scanCode);
      expect(flow.notice.value?.error).toBe(true);
      expect(flow.boxes.value.map(item => item.scanCode)).toEqual(['A', 'B']);
    }
    expect(flow.notice.value?.text).toBe('料箱已装车');
    expect(api.submitBatch).not.toHaveBeenCalled();
  });
  it('提交前版本或板件变化时停止，重新确认后提交最新快照', async () => {
    const flow = await ready();
    objects.set('B', box('B', ['P4', 'P5'], 8));
    await flow.submit();
    expect(api.submitBatch).not.toHaveBeenCalled();
    expect(flow.notice.value?.text).toContain('重新核对');
    expect(flow.totals.value.quantity).toBe(4);
    await flow.submit();
    expect(vi.mocked(api.submitBatch).mock.calls[0][0].boxes[1]).toEqual({ boxCode: 'B', version: 8 });
  });
  it('资格失效或中途退出时不提交', async () => {
    const flow = await ready();
    objects.get('B')!.eligibility = { allowed: false, reason: '料箱已占用' };
    await flow.submit();
    expect(flow.notice.value?.text).toContain('料箱已占用');
    expect(flow.boxes.value).toHaveLength(2);
    objects.set('B', box('B'));
    const submit = flow.submit(); flow.dispose(); await submit;
    expect(api.submitBatch).not.toHaveBeenCalled();
  });
  it('明确拒绝后保留箱清单，用新请求再次核对提交', async () => {
    vi.mocked(api.submitBatch).mockRejectedValueOnce(new ApiRequestError('不属于同一工厂', 422));
    const flow = await ready(); await flow.submit();
    expect(flow.boxes.value).toHaveLength(2);
    expect(flow.batchPending.value).toBeNull();
    await flow.submit();
    const calls = vi.mocked(api.submitBatch).mock.calls;
    expect(calls[1][0].requestId).not.toBe(calls[0][0].requestId);
  });
  it.each([new ApiRequestError('部分成功', 400, { sapDocumentNos: ['001'] }), new ApiRequestError('待核实', 409),
    new ApiRequestError('未知', 503), new Error('断网')])('整批未决时禁止单独提交原箱，保留重试凭据 %s', async error => {
    vi.mocked(api.submitBatch).mockRejectedValueOnce(error);
    const flow = await ready(); await flow.submit();
    const input = vi.mocked(api.submitBatch).mock.calls[0][0];
    expect(flow.batchPending.value?.input).toEqual(input);
    flow.clear(); flow.dispose();
    const next = open(); await next.scan('A');
    expect(next.object.value).toBeNull();
    expect(next.notice.value?.text).toContain('待核实');
    await next.scan('C'); await next.submit();
    expect(api.submit).toHaveBeenCalledWith({ containerType: 'BOX', containerCode: 'C' }, 1, expect.any(String));
    expect(next.batchPending.value?.input).toEqual(input);
    await next.submit();
    expect(vi.mocked(api.submitBatch).mock.calls[1][0]).toEqual(input);
    expect(next.batchPending.value).toBeNull();
  });
  it('单箱待核实记录不能混进新的多箱申请', async () => {
    vi.mocked(api.submit).mockRejectedValueOnce(new Error('网络异常'));
    const flow = open();
    await flow.scan('B'); await flow.submit(); await flow.scan('A'); await flow.scan('B');
    expect(flow.notice.value?.text).toContain('待核实');
    expect(flow.boxes.value.map(row => row.scanCode)).toEqual(['A']);
    await flow.scan('C'); await flow.submit();
    expect(api.submitBatch).toHaveBeenCalledOnce();
    await flow.scan('B');
    expect(flow.pending.value?.input.object.containerCode).toBe('B');
  });
  it('兼容旧版单箱批量待核实记录，不拆单、不自动重发、不允许通过整车重复提交', async () => {
    const input = { requestId: 'original-batch', boxes: [{ boxCode: 'A', version: 2 }] };
    usePendingSubmission('warehouse-batch', validBatch).save(input, '待核实');
    const flow = open();
    flow.resume();
    expect(flow.batchPending.value?.input).toEqual(input);
    const vehicle = box('A');
    vehicle.scanCode = vehicle.object.containerCode = 'CAR';
    vehicle.scanType = vehicle.object.containerType = 'VEHICLE';
    objects.set('CAR', vehicle);
    await flow.scan('CAR');
    expect(flow.object.value).toBeNull();
    expect(flow.notice.value?.text).toContain('待核实');
    expect(api.submitBatch).not.toHaveBeenCalled();
    await flow.submit();
    expect(api.submitBatch).toHaveBeenCalledWith(input);
    expect(api.submit).not.toHaveBeenCalled();
    expect(flow.batchPending.value).toBeNull();
  });
  it('识别同一料箱的其他扫码值时定位原箱，不重复加入', async () => {
    const flow = await ready();
    objects.set('ALIAS-A', { ...box('A'), scanCode: 'ALIAS-A' });
    const locate = vi.fn();
    await flow.scan('ALIAS-A', locate);
    expect(locate).toHaveBeenCalledWith(0);
    expect(flow.boxes.value).toHaveLength(2);
  });
});
