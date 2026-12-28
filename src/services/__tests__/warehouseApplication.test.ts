import { testRequest } from './helpers/testRequest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockData } from './fixtures/nariBackend';
import * as mock from './fixtures/nariBackend';
import { seedTestSession } from './helpers/authSession';
import { panelPackingApi } from '../panelPacking';
import { warehouseApplicationApi as api, type ApplicationObject, type ApplicationReceipt } from '../warehouseApplication';
import { useWarehouseApplication } from '../../composables/useWarehouseApplication';

const storage = new Map<string, unknown>();
const network = vi.fn(testRequest);
async function finish<T>(promise: Promise<T>): Promise<T> { await vi.runAllTimersAsync(); return promise; }
beforeEach(async () => {
  vi.useFakeTimers();
  storage.clear(); network.mockClear(); resetMockData();
  vi.stubGlobal('uni', { request: network,
    getStorageSync: (key: string) => storage.get(key) || '',
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key) });
  seedTestSession();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('warehouse application', () => {
  it('queries without scanType; submits the entire object and version once; clears only on full success', async () => {
    const flow = useWarehouseApplication();
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.scan(' CAR-APPLY '));
    expect(transport.mock.lastCall?.[0].data).toEqual({ scanCode: 'CAR-APPLY' });
    expect(flow.object.value?.object.containerType).toBe('VEHICLE');
    expect(flow.object.value?.boxes).toHaveLength(4);
    expect(flow.object.value?.totalMaterialQuantity).toBe(8);
    expect(flow.orders.value.reduce((sum, order) => sum + order.quantity, 0)).toBe(8);
    expect(flow.canSubmit.value).toBe(true);
    expect(transport).toHaveBeenCalledOnce();
    transport.mockClear();
    await finish(Promise.all([flow.submit(), flow.submit()]));
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.lastCall?.[0].data).toEqual({ requestId: expect.any(String), object: { containerType: 'VEHICLE', containerCode: 'CAR-APPLY' }, version: 1 });
    expect(flow.object.value).toBeNull();
    expect(flow.completedVehicle.value).toMatchObject({ code: 'CAR-APPLY', sapNos: [expect.stringContaining('SAP-MOCK-')] });
    expect((await finish(api.getObject('CAR-APPLY'))).totalMaterialQuantity).toBe(8);
    expect(network).toHaveBeenCalled();
  });
  it('keeps an eligible box through invalid additional scans until the list is cleared', async () => {
    const flow = useWarehouseApplication();
    await finish(flow.scan('CAR-APPLY'));
    await finish(flow.scan('BOX-NR-240818'));
    expect(flow.orders.value.flatMap(order => order.boxes.flatMap(box => box.materials))).toHaveLength(3);
    await finish(flow.scan('BOX-APPLY-QUANTITY'));
    expect(flow.object.value?.object.containerCode).toBe('BOX-NR-240818');
    expect(flow.notice.value?.text).toBe('载具或箱子编码不存在');
    await finish(flow.scan('UNKNOWN'));
    expect(flow.object.value?.object.containerCode).toBe('BOX-NR-240818');
    expect(flow.canSubmit.value).toBe(true);
    expect(flow.notice.value?.text).toBe('载具或箱子编码不存在');
    await finish(flow.scan('CONTAINER-AMBIGUOUS'));
    expect(flow.notice.value?.text).toContain('无法唯一识别');
    flow.clear();
    expect(flow.object.value).toBeNull();
    await finish(flow.scan('BOX-NR-240818'));
    expect(flow.orders.value.flatMap(order => order.boxes.flatMap(box => box.materials))).toHaveLength(3);
    const get = vi.spyOn(api, 'getObject');
    await flow.scan('X'.repeat(129));
    await flow.scan('   ');
    expect(get).not.toHaveBeenCalled();
    expect(flow.object.value?.object.containerCode).toBe('BOX-NR-240818');
  });
  it('disables empty and ineligible objects and preserves complete long lists', async () => {
    const flow = useWarehouseApplication();
    const submit = vi.spyOn(api, 'submit');
    for (const code of ['BOX-1', 'CAR-EMPTY', 'BOX-APPLY-BLOCKED']) {
      await finish(flow.scan(code));
      expect(flow.object.value).not.toBeNull();
      expect(flow.canSubmit.value).toBe(false);
      await flow.submit();
    }
    expect(submit).not.toHaveBeenCalled();
    await finish(flow.scan('CAR-APPLY-LONG'));
    expect(flow.object.value?.boxes).toHaveLength(30);
    expect(flow.object.value?.totalMaterialQuantity).toBe(30);
    await finish(flow.scan('BOX-LONG'));
    expect(flow.orders.value.flatMap(order => order.boxes.flatMap(box => box.materials))).toHaveLength(30);
  });
  it('loads read-only box detail with context, locks background actions, and keeps the submission snapshot', async () => {
    const flow = useWarehouseApplication();
    await finish(flow.scan('CAR-APPLY'));
    const selected = flow.object.value;
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.openMaterials('BOX-APPLY-01'));
    expect(transport.mock.lastCall?.[0].data).toEqual({ boxCode: 'BOX-APPLY-01', context: 'WAREHOUSE_APPLICATION' });
    expect(flow.detail.value?.materials).toHaveLength(1);
    expect(flow.canSubmit.value).toBe(false);
    await flow.scan('BOX-1'); await flow.submit();
    expect(flow.object.value).toBe(selected);
    expect(transport).toHaveBeenCalledOnce();
    flow.closeMaterials();
    expect(flow.detail.value).toBeNull();
    await flow.openMaterials('FOREIGN');
    expect(transport).toHaveBeenCalledOnce();
    await finish(flow.openMaterials('BOX-APPLY-DETAIL-FAIL'));
    expect(flow.detail.value).toBeNull();
    expect(flow.notice.value?.text).toBe('箱内物料查询失败，请重试');
    expect(flow.object.value).toBe(selected);
    expect(flow.canSubmit.value).toBe(true);
  });
  it.each(['MES', 'SAP'])('requires a fresh scan after an explicit %s refusal and submits it with a new UUID', async (stage) => {
    const flow = useWarehouseApplication();
    await finish(flow.scan(`BOX-APPLY-${stage}-FAIL`));
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.submit());
    expect(flow.notice.value?.text).toContain(stage);
    expect(flow.notice.value?.error).toBe(true);
    expect(flow.canSubmit.value).toBe(false);
    expect(transport).toHaveBeenCalledOnce();
    const first = (transport.mock.lastCall?.[0].data as { requestId: string }).requestId;
    await finish(flow.scan(`BOX-APPLY-${stage}-FAIL`));
    await finish(flow.submit());
    expect((transport.mock.lastCall?.[0].data as { requestId: string }).requestId).not.toBe(first);
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it('detects latest container versions before submission without changing material bindings', async () => {
    const flow = useWarehouseApplication();
    await finish(flow.scan('BOX-NR-240818'));
    await finish(panelPackingApi.unbindAll('BOX-NR-240818', 1));
    await finish(flow.submit());
    expect(flow.notice.value?.text).toContain('对象信息已变化');
    expect(flow.object.value?.totalMaterialQuantity).toBe(3);
    expect((await finish(panelPackingApi.getBox('BOX-NR-240818'))).totalQuantity).toBe(0);
  });
  it('rejects inconsistent scan data and retains the original request for a mismatched receipt', async () => {
    const flow = useWarehouseApplication();
    const valid = await finish(api.getObject('BOX-NR-240818'));
    const get = vi.spyOn(api, 'getObject');
    for (const invalid of [{ ...valid, totalMaterialQuantity: 2 }, { ...valid, scanType: 'LOCATION' },
      { ...valid, boxes: [...valid.boxes, ...valid.boxes] }, { ...valid, boxes: [{ ...valid.boxes[0], version: 0 }] }]) {
      get.mockResolvedValueOnce(invalid as ApplicationObject);
      await flow.scan('BOX-NR-240818');
      expect(flow.object.value).toBeNull();
      expect(flow.notice.value?.error).toBe(true);
    }
    get.mockRestore();
    await finish(flow.scan('BOX-NR-240818'));
    const receipt: ApplicationReceipt = { requestId: 'id', applicationNo: 'JK-1', sapDocumentNos: ['SAP-1', 'SAP-2'], wmsPendingCreated: true, processedTime: '2026-09-17T00:00:00Z' };
    const submit = vi.spyOn(api, 'submit');
    submit.mockResolvedValueOnce(receipt);
    await flow.submit();
    expect(flow.pending.value?.boxCodes).toEqual(['BOX-NR-240818']);
    expect(flow.notice.value?.text).toContain('回执与本次请求不一致');
    vi.spyOn(api, 'verify').mockImplementationOnce(async id => ({ kind: 'SUCCEEDED', receipt: { ...receipt, requestId: id } }));
    await finish(flow.verify());
    expect(submit).toHaveBeenCalledOnce();
    expect(flow.object.value).toBeNull();
    expect(flow.notice.value?.text).toContain('SAP-1、SAP-2');
  });
  it('drops late scan/detail/submit results after clearing and blocks concurrent operations', async () => {
    const flow = useWarehouseApplication();
    const query = flow.scan('CAR-APPLY');
    await flow.scan('BOX-1');
    flow.clear(); await finish(query);
    expect(flow.object.value).toBeNull();
    await finish(flow.scan('CAR-APPLY'));
    const detail = flow.openMaterials('BOX-APPLY-01');
    flow.clear(); await finish(detail);
    expect(flow.detail.value).toBeNull();
    await finish(flow.scan('BOX-NR-240818'));
    const submit = flow.submit();
    expect(flow.disabled.value).toBe(true);
    flow.clear(); expect(flow.object.value).not.toBeNull();
    flow.dispose(); await finish(submit);
    expect(flow.notice.value).toBeNull();
    expect(flow.object.value).toBeNull();
  });
});
