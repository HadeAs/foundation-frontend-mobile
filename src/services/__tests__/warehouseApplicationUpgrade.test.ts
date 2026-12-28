import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { warehouseApplicationApi as api, type ApplicationObject, type ApplicationReceipt } from '../warehouseApplication';
import { panelPackingApi } from '../panelPacking';
import { useWarehouseApplication } from '../../composables/useWarehouseApplication';
import { ApiRequestError } from '../nariRequest';
import ApplicationPage from '../../pages/warehouse-application/index.vue';
import ScanInput from '../../components/ScanInput.vue';
import type { BoxMaterials } from '../warehouseApplication';
import { seedTestSession } from './helpers/authSession';

const hooks = vi.hoisted(() => ({ show: [] as (() => void)[], hide: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({ onBackPress: vi.fn(), onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn) }));

const object = (type: 'BOX' | 'VEHICLE' = 'BOX'): ApplicationObject => ({
  scanType: type, scanCode: type === 'BOX' ? 'BOX-1' : 'CAR-1', object: { containerType: type, containerCode: type === 'BOX' ? 'BOX-1' : 'CAR-1', version: 7,
    contentState: 'LOADED' },
  boxes: [{ boxCode: 'BOX-1', version: type === 'BOX' ? 7 : 3, materialQuantity: 1,
    materials: [{ lineType: 'PANEL', panelCode: 'PANEL-1', materialCode: 'MAT-1', materialBatch: '000001', orderNo: 'SO-1', quantity: 1 }] }],
  totalMaterialQuantity: 1, eligibility: { allowed: true }
});
const receipt = (requestId: string): ApplicationReceipt => ({ requestId, applicationNo: 'APPLY-1', sapDocumentNos: ['SAP-1'],
  wmsPendingCreated: true, processedTime: '2026-10-12T01:00:00Z' });
async function scannedBox(code: string) {
  const row = object();
  row.object.containerCode = row.scanCode = row.boxes[0].boxCode = code;
  row.boxes[0].materials[0].panelCode = 'P-' + code;
  return row;
}
async function ready(value = object()) {
  vi.spyOn(api, 'getObject').mockResolvedValue(value); const flow = useWarehouseApplication(); await flow.scan(value.scanCode); return flow;
}
beforeEach(() => {
  const storage = new Map<string, unknown>();
  hooks.show.length = hooks.hide.length = 0;
  vi.stubGlobal('uni', { navigateBack: vi.fn(), getStorageSync: (key: string) => storage.get(key) ?? '',
    setStorageSync: (key: string, value: unknown) => storage.set(key, value) });
  seedTestSession();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('warehouse application 2026-10-12.1', () => {
  it('缴库申请无页签，连续扫箱后可定位、查看明细、移除和一次提交，息屏保留清单', async () => {
    const get = vi.spyOn(api, 'getObject').mockImplementation(scannedBox);
    const submit = vi.spyOn(api, 'submitBatch').mockImplementation(async input => receipt(input.requestId));
    const bind = vi.spyOn(panelPackingApi, 'bind');
    const page = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      const scan = async (code: string) => { page.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises(); };
      const cards = () => page.findAll('.batch-card');
      expect(page.find('[role="tablist"]').exists()).toBe(false);
      expect(page.text()).not.toContain('无车多箱');
      expect(page.get('.footer .primary').attributes('disabled')).toBeDefined();
      await scan('BOX-1');
      expect(page.find('.object-card').exists()).toBe(false);
      expect(page.get('.batch-count').text()).toBe('待申请 1 箱 · 1 件 · 1 个订单');
      expect(cards()).toHaveLength(1);
      expect(cards()[0].text()).toContain('BOX-1');
      expect(page.get('.footer .primary').text()).toBe('确认申请（1 箱）');
      expect(page.getComponent(ScanInput).props('placeholder')).toContain('继续扫描');
      await scan('BOX-2'); await scan('BOX-3');
      expect(page.get('.batch-count').text()).toContain('3 箱 · 3 件 · 1 个订单');
      expect(cards()[0].text()).toContain('BOX-3');
      expect(page.text()).not.toMatch(/待绑定|本次新增|补扫/);
      await scan('BOX-1');
      expect(get).toHaveBeenCalledTimes(3);
      expect(page.get('.list-scroll').attributes('scroll-into-view')).toBe('batch-card-0');
      expect(cards()[2].text()).toContain('BOX-1');
      await cards()[1].get('.link').trigger('tap');
      expect(page.get('[role="dialog"]').text()).toContain('P-BOX-2');
      expect(page.getComponent(ScanInput).props('disabled')).toBe(true);
      await scan('BOX-4');
      expect(get).toHaveBeenCalledTimes(3);
      await page.get('.detail-footer button').trigger('tap');
      await page.get('[aria-label="移除料箱 BOX-2"]').trigger('tap');
      hooks.hide.forEach(hide => hide()); hooks.show.forEach(show => show());
      await page.vm.$nextTick();
      expect(cards()).toHaveLength(2);
      expect(page.get('.footer .primary').text()).toBe('确认申请（2 箱）');
      await page.get('.footer .primary').trigger('tap');
      await flushPromises();
      expect(bind).not.toHaveBeenCalled();
      expect(submit).toHaveBeenCalledOnce();
      expect(submit).toHaveBeenCalledWith({ requestId: expect.any(String),
        boxes: [{ boxCode: 'BOX-1', version: 7 }, { boxCode: 'BOX-3', version: 7 }] });
      expect(cards()).toHaveLength(0);
      expect(page.find('[role="dialog"]').exists()).toBe(false);
      expect(page.getComponent(ScanInput).props('placeholder')).toBe('扫描或输入载具/箱子编码');
    } finally { page.unmount(); }
  });

  it('缴库申请从两箱移除至一箱仍显示清单，移除最后一箱恢复初始扫码状态', async () => {
    vi.spyOn(api, 'getObject').mockImplementation(scannedBox);
    const page = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      const scanner = page.getComponent(ScanInput);
      for (const code of ['BOX-1', 'BOX-2']) { scanner.vm.$emit('scan', code); await flushPromises(); }
      await page.get('[aria-label="移除料箱 BOX-1"]').trigger('tap');
      expect(page.get('.batch-count').text()).toBe('待申请 1 箱 · 1 件 · 1 个订单');
      expect(page.get('.batch-card').text()).toContain('BOX-2');
      expect(page.get('.footer .primary').text()).toBe('确认申请（1 箱）');
      expect(page.get('.footer .primary').attributes('disabled')).toBeUndefined();
      await page.get('[aria-label="移除料箱 BOX-2"]').trigger('tap');
      expect(page.find('.batch-card').exists()).toBe(false);
      expect(page.find('.batch-count').exists()).toBe(false);
      expect(scanner.props('placeholder')).toBe('扫描或输入载具/箱子编码');
      expect(page.get('.footer .primary').attributes('disabled')).toBeDefined();
    } finally { page.unmount(); }
  });

  it('accepts absent optional names and units while preserving batch text', async () => {
    const flow = await ready();
    const row = flow.orders.value[0].boxes[0].materials[0];
    expect(flow.canSubmit.value).toBe(true);
    expect(row.materialBatch).toBe('000001');
    expect(row.materialName).toBeUndefined(); expect(row.unit).toBeUndefined();
  });
  it('requires exactly one unit per actual panel code', async () => {
    const value = object(); value.boxes[0].materials[0].materialName = '板件'; value.boxes[0].materials[0].unit = '件';
    value.boxes[0].materials[0].quantity = 2; value.boxes[0].materialQuantity = value.totalMaterialQuantity = 2;
    vi.spyOn(api, 'getObject').mockResolvedValue(value); const flow = useWarehouseApplication(); await flow.scan('BOX-1');
    expect(flow.object.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
  });
  it('does not clear on a success-shaped receipt for another request', async () => {
    const flow = await ready(); vi.spyOn(api, 'submit').mockResolvedValue(receipt('47ab7945-b324-4ed4-a10a-af734b83de07'));
    await flow.submit(); expect(flow.pending.value).not.toBeNull(); expect(flow.notice.value?.error).toBe(true);
  });
  it.each([false, true])('completes an application when the receipt reports wmsPendingCreated=%s', async wmsPendingCreated => {
    const flow = await ready();
    const submit = vi.spyOn(api, 'submit').mockImplementation(async (_target, _version, id) => ({ ...receipt(id!), wmsPendingCreated }));
    await flow.submit();
    expect(flow.pending.value).toBeNull();
    expect(flow.object.value).toBeNull();
    expect(flow.notice.value).toEqual({ text: '缴库申请成功，申请单号：APPLY-1，缴库单号：SAP-1', error: false });
    expect(submit).toHaveBeenCalledOnce();
  });
  it('preserves the original request and input for read-only verification after an uncertain application response', async () => {
    const value = object(); value.boxes[0].materials[0].materialName = '板件'; value.boxes[0].materials[0].unit = '件';
    vi.spyOn(api, 'getObject').mockResolvedValue(value); const flow = useWarehouseApplication(); await flow.scan('BOX-1');
    const submit = vi.spyOn(api, 'submit').mockRejectedValue(new ApiRequestError('申请结果未知', 503));
    await flow.submit(); await flow.submit(); expect(submit.mock.calls[0][2]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(submit).toHaveBeenCalledOnce();
    expect(flow.pending.value?.input).toEqual({ requestId: submit.mock.calls[0][2], object: submit.mock.calls[0][0], version: 7 });
  });
  it('accepts quantity summaries and optional batch without inventing an actual panel code', async () => {
    const value = object(); value.boxes[0].materials = [{ lineType: 'QUANTITY', materialCode: 'MAT-2', orderNo: 'SO-2', quantity: 5 }];
    value.boxes[0].materialQuantity = value.totalMaterialQuantity = 5;
    const flow = await ready(value); expect(flow.canSubmit.value).toBe(true);
    const row = flow.orders.value[0].boxes[0].materials[0];
    expect(row.panelCode).toBeUndefined(); expect(row.materialBatch).toBeUndefined();
  });
  it('does not equate zero material bindings or fixture usage with confirmed physical emptiness', async () => {
    const value = object(); value.object.contentState = 'UNKNOWN'; value.object.runtimeUsage = 'FIXTURE';
    value.boxes[0].materials = []; value.boxes[0].materialQuantity = value.totalMaterialQuantity = 0;
    const flow = await ready(value); expect(flow.object.value?.object.contentState).toBe('UNKNOWN');
    expect(flow.canSubmit.value).toBe(false); expect(flow.notice.value?.text).toBe('当前对象无可处理物料');
  });
  it('rejects duplicate actual panel codes across different boxes in a whole vehicle snapshot', async () => {
    const value = object('VEHICLE'); value.boxes.push({ ...value.boxes[0], boxCode: 'BOX-2' }); value.totalMaterialQuantity = 2;
    const flow = await ready(value); expect(flow.object.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
  });
  it.each([
    ['invalid optional batch', (value: ApplicationObject) => Object.assign(value.boxes[0].materials[0], { materialBatch: 1 })],
    ['invalid quantity identity', (value: ApplicationObject) => Object.assign(value.boxes[0].materials[0], { lineType: 'QUANTITY' })],
    ['invalid current location', (value: ApplicationObject) => Object.assign(value.object, { location: { locationCode: 'LOC-1' } })],
    ['invalid physical state', (value: ApplicationObject) => Object.assign(value.object, { contentState: 'AVAILABLE' })]
  ] as const)('rejects inconsistent object data (%s) instead of submitting a partial snapshot', async (_name, change) => {
    const value = object(); change(value); const flow = await ready(value); expect(flow.object.value).toBeNull(); expect(flow.canSubmit.value).toBe(false);
  });
  it('uses complete read-only detail from either source and keeps the original application object version', async () => {
    const flow = await ready(object('VEHICLE')); const selected = flow.object.value;
    const query = vi.spyOn(api, 'getMaterials'); const detail: BoxMaterials = { box: { containerType: 'BOX', containerCode: 'BOX-1', version: 99 },
      sourceSystem: 'WMS', materials: object().boxes[0].materials, totalQuantity: 1 };
    for (const sourceSystem of ['LES', 'WMS'] as const) {
      query.mockResolvedValueOnce({ ...detail, sourceSystem }); await flow.openMaterials('BOX-1');
      expect(flow.detail.value?.sourceSystem).toBe(sourceSystem); expect(flow.canSubmit.value).toBe(false);
      const calls = query.mock.calls.length; await flow.openMaterials('BOX-1'); await flow.scan('BOX-1'); await flow.submit(); expect(query).toHaveBeenCalledTimes(calls);
      flow.closeMaterials(); expect(flow.object.value).toBe(selected);
    }
    const submit = vi.spyOn(api, 'submit').mockImplementation(async (_target, _version, id) => receipt(id!)); await flow.submit();
    expect(submit).toHaveBeenCalledWith({ containerType: 'VEHICLE', containerCode: 'CAR-1' }, 7, expect.any(String)); expect(flow.object.value).toBeNull();
  });
  it.each([new Error('网络异常'), new ApiRequestError('结果未知', 503), new ApiRequestError('请求超时', 408)])(
    'only verifies the original request after %s', async error => {
      const flow = await ready();
      const submit = vi.spyOn(api, 'submit').mockRejectedValueOnce(error);
      await flow.submit();
      expect(flow.pending.value?.input).toMatchObject({ version: 7 });
      const verify = vi.spyOn(api, 'verify').mockImplementation(async id => ({ kind: 'SUCCEEDED', receipt: receipt(id) }));
      await flow.verify();
      expect(verify).toHaveBeenCalledWith(submit.mock.calls[0][2]);
      expect(submit).toHaveBeenCalledOnce();
      expect(flow.pending.value).toBeNull();
    }
  );
  it('requires a fresh eligible snapshot before reapplying for a box explicitly refused by SAP', async () => {
    const flow = await ready();
    const reason = '领料金额比例不足';
    const send = vi.spyOn(api, 'submit').mockRejectedValueOnce(new ApiRequestError(reason, 422))
      .mockImplementationOnce(async (_target, _version, id) => receipt(id!));
    await flow.submit();
    expect(flow.notice.value?.text).toBe(reason);
    expect(flow.pending.value).toBeNull();
    expect(flow.canSubmit.value).toBe(false);
    await flow.submit();
    const blocked = object(); blocked.eligibility = { allowed: false, reason };
    vi.mocked(api.getObject).mockResolvedValueOnce(blocked);
    await flow.scan('BOX-1'); await flow.submit();
    expect(send).toHaveBeenCalledOnce();
    const qualified = object(); qualified.object.version = qualified.boxes[0].version = 10;
    vi.mocked(api.getObject).mockResolvedValueOnce(qualified);
    await flow.scan('BOX-1'); await flow.submit();
    expect(send.mock.calls[1].slice(0, 2)).toEqual([{ containerType: 'BOX', containerCode: 'BOX-1' }, 10]);
    expect(send.mock.calls[1][2]).not.toBe(send.mock.calls[0][2]);
  });
  it.each([
    ['BOX', { wmsPendingCreated: false, sapDocumentNos: ['SAP-1', 'SAP-2'] }],
    ['VEHICLE', { wmsPendingCreated: false, sapDocumentNos: [] }],
    ['BOX', null],
    ['VEHICLE', undefined]
  ] as const)('keeps an incomplete success envelope for %s (%j) pending across re-entry', async (type, data) => {
    const flow = await ready(object(type));
    const request = vi.fn((options: UniNamespace.RequestOptions) => {
      options.success?.({ statusCode: 200, header: {}, cookies: [], data: { code: 0, message: 'ok', data } });
    });
    vi.stubGlobal('uni', { ...uni, request });
    await flow.submit();
    const reopened = useWarehouseApplication();
    expect(reopened.pending.value?.input).toEqual(flow.pending.value?.input);
    expect(reopened.pending.value?.boxCodes).toEqual(['BOX-1']);
    expect(reopened.completedVehicle.value).toBeNull();
    expect(reopened.canSubmit.value).toBe(false);
    await reopened.submit();
    expect(request).toHaveBeenCalledOnce();
  });
  it('scans and submits another eligible box while retaining each uncertain SAP request across re-entry', async () => {
    const first = object();
    const second = object();
    second.scanCode = second.object.containerCode = second.boxes[0].boxCode = 'BOX-2';
    second.object.version = second.boxes[0].version = 21;
    const get = vi.spyOn(api, 'getObject').mockImplementation(async code => code === 'BOX-1' ? first : second);
    const send = vi.spyOn(api, 'submit').mockRejectedValueOnce(new ApiRequestError('SAP 拒绝，领料金额比例不足', 409))
      .mockRejectedValueOnce(new Error('网络中断')).mockImplementation(async (_target, _version, id) => receipt(id!));
    const page = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      const scan = async (code: string) => {
        expect(page.getComponent(ScanInput).props('disabled')).toBe(false);
        page.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises();
      };
      const confirm = async () => { await page.get('.footer .primary').trigger('tap'); await flushPromises(); };
      await scan('BOX-1'); await confirm();
      expect(page.get('.pending-submission').text()).toContain('领料金额比例不足');
      // A disabled or ineligible second box must not submit the previous box's request.
      second.eligibility = { allowed: false, reason: '本箱暂不可申请' };
      await scan('BOX-2'); await confirm();
      expect(page.find('.pending-submission').exists()).toBe(false);
      expect(send).toHaveBeenCalledOnce();
      second.eligibility = { allowed: true };
      await scan('BOX-2'); await confirm();
      expect(get.mock.calls.map(([code]) => code)).toEqual(['BOX-1', 'BOX-2', 'BOX-2']);
      expect(send.mock.calls[1].slice(0, 2)).toEqual([{ containerType: 'BOX', containerCode: 'BOX-2' }, 21]);
      expect(send.mock.calls[1][2]).not.toBe(send.mock.calls[0][2]);
      expect(page.get('.pending-submission').text()).toContain('BOX-2');
      await page.get('.footer button').trigger('tap');
      hooks.hide.forEach(hide => hide()); hooks.show.forEach(show => show()); await flushPromises();
      expect(page.find('.pending-submission').exists()).toBe(false);
      expect(send).toHaveBeenCalledTimes(2);
    } finally { page.unmount(); }

    const reopened = useWarehouseApplication();
    const verify = vi.spyOn(api, 'verify').mockResolvedValueOnce({ kind: 'SAP_REJECTED', reason: '订单未通过' })
      .mockResolvedValue({ kind: 'VERIFY' });
    await reopened.scan('BOX-2');
    expect(verify).toHaveBeenCalledWith(send.mock.calls[1][2]);
    expect(reopened.object.value?.object.containerCode).toBe('BOX-2');
    await reopened.scan('BOX-1');
    expect(reopened.boxes.value.map(row => row.scanCode)).toEqual(['BOX-2']);
    expect(reopened.notice.value?.text).toContain('待核实');
    reopened.clear();
    first.eligibility = { allowed: false, reason: '领料金额比例不足' };
    await reopened.scan('BOX-1'); await reopened.submit();
    expect(verify).toHaveBeenLastCalledWith(send.mock.calls[0][2]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(reopened.pending.value?.input.requestId).toBe(send.mock.calls[0][2]);
    expect(reopened.pending.value?.reason).toContain('领料金额比例不足');
    expect(reopened.disabled.value).toBe(false);
  });

  it('submits a new box successfully without discarding a legacy SAP checkpoint for the first box', async () => {
    const flow = await ready();
    const send = vi.spyOn(api, 'submit').mockRejectedValueOnce(new ApiRequestError('SAP 拒绝，领料金额比例不足', 503))
      .mockImplementation(async (_target, _version, id) => receipt(id!));
    const set = vi.spyOn(uni, 'setStorageSync');
    await flow.submit();
    const [key] = set.mock.calls[0];
    const original = flow.pending.value!;
    uni.setStorageSync(key, { input: original.input, reason: original.reason });
    const page = useWarehouseApplication();
    const second = object();
    second.scanCode = second.object.containerCode = second.boxes[0].boxCode = 'BOX-2';
    second.object.version = second.boxes[0].version = 14;
    vi.mocked(api.getObject).mockResolvedValueOnce(second);
    await page.scan('BOX-2'); await page.submit();
    expect(send.mock.calls[1].slice(0, 2)).toEqual([{ containerType: 'BOX', containerCode: 'BOX-2' }, 14]);
    expect(send.mock.calls[1][2]).not.toBe(original.input.requestId);
    expect(page.notice.value?.text).toContain('缴库申请成功');
    expect(page.pending.value).toBeNull();
    await page.scan('BOX-1');
    expect(page.pending.value?.input).toEqual(original.input);
    const verify = vi.spyOn(api, 'verify').mockResolvedValue({ kind: 'VERIFY' });
    await page.verify();
    expect(verify).toHaveBeenCalledWith(original.input.requestId);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('shows processing without a pending warning until the result is unknown', async () => {
    vi.spyOn(api, 'getObject').mockResolvedValue(object());
    let finish!: (result: ApplicationReceipt) => void;
    const post = vi.spyOn(api, 'submit').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const wrapper = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      wrapper.getComponent(ScanInput).vm.$emit('scan', 'BOX-1');
      await flushPromises();
      await wrapper.get('.footer .primary').trigger('tap');
      expect(wrapper.text()).toContain('提交中');
      expect(wrapper.find('.pending-submission').exists()).toBe(false);
      finish({ ...receipt(post.mock.calls[0][2]!), wmsPendingCreated: false });
      await flushPromises();
      expect(wrapper.text()).toContain('缴库申请成功');
      expect(wrapper.find('.pending-submission').exists()).toBe(false);
    } finally { wrapper.unmount(); }
  });
  it('ignores hidden scans and late detail results after loading a new object', async () => {
    let flow = await ready(object('VEHICLE')); let resolve!: (value: BoxMaterials) => void;
    vi.spyOn(api, 'getMaterials').mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const work = flow.openMaterials('BOX-1'); flow.dispose(); await flow.scan(''); expect(flow.notice.value).toBeNull();
    flow = useWarehouseApplication(); flow.resume(); vi.mocked(api.getObject).mockResolvedValue(object()); await flow.scan('BOX-1');
    resolve({ box: object().object, sourceSystem: 'LES', totalQuantity: 1, materials: object().boxes[0].materials }); await work;
    expect(flow.object.value?.scanType).toBe('BOX'); expect(flow.detail.value).toBeNull(); expect(flow.busy.value).toBe(false);
  });
  it('keeps the original request pending across hide/show without starting an overlapping submission', async () => {
    const flow = await ready(); let reject!: (error: Error) => void;
    const submit = vi.spyOn(api, 'submit').mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
      .mockRejectedValue(new ApiRequestError('新申请结果未知', 503));
    const old = flow.submit(); const input = submit.mock.calls[0]; flow.pause(); flow.resume(); await flow.scan('BOX-1'); await flow.submit();
    expect(submit).toHaveBeenCalledOnce();
    reject(new ApiRequestError('旧申请被拒绝', 400)); await old; await flow.submit();
    expect(submit).toHaveBeenCalledOnce(); expect(flow.object.value?.eligibility.allowed).toBe(false); expect(flow.notice.value?.text).toBe('旧申请被拒绝');
    expect(flow.pending.value).toBeNull(); expect(input[2]).toMatch(/^[0-9a-f-]{36}$/i);
  });
  it('shows optional batch and physical state without changing the fixed page workflow, and retains the object on wake', async () => {
    vi.spyOn(api, 'getObject').mockResolvedValue(object());
    const wrapper = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show()); expect(wrapper.find('.list-scroll').exists()).toBe(false);
      wrapper.getComponent(ScanInput).vm.$emit('scan', 'BOX-1'); await flushPromises();
      expect(wrapper.find('.material-rows').exists()).toBe(false);
      await wrapper.get('.batch-card .link').trigger('tap');
      expect(wrapper.text()).toContain('已确认非空'); expect(wrapper.text()).toContain('批次 000001');
      expect(wrapper.get('.material-quantity').text()).toBe('1'); expect(wrapper.text()).not.toContain('undefined');
      await wrapper.get('.detail-footer button').trigger('tap');
      expect(wrapper.get('.footer .primary').attributes('disabled')).toBeUndefined();
      hooks.hide.forEach(hide => hide()); hooks.show.forEach(show => show()); await wrapper.vm.$nextTick();
      expect(wrapper.get('.batch-card').text()).toContain('BOX-1');
      await wrapper.get('.batch-card .link').trigger('tap');
      expect(wrapper.get('[role="dialog"]').text()).toContain('批次 000001');
    } finally { wrapper.unmount(); }
  });
  it.each(['是', '否'])('整车缴库申请成功后选择“%s”，保留本次料车且不会重复申请', async choice => {
    const vehicle = object('VEHICLE');
    vehicle.object.containerCode = '车/A&01';
    const get = vi.spyOn(api, 'getObject').mockResolvedValue(vehicle);
    const submit = vi.spyOn(api, 'submit').mockImplementation(async (_object, _version, id) => receipt(id!));
    const navigate = vi.fn<(_options: { url: string; success(): void; fail(): void }) => void>();
    vi.stubGlobal('uni', { ...uni, navigateTo: navigate });
    const page = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      const scanner = page.getComponent(ScanInput);
      scanner.vm.$emit('scan', vehicle.scanCode); await flushPromises();
      await page.get('.footer .primary').trigger('tap'); await flushPromises();
      hooks.hide.forEach(hide => hide()); hooks.show.forEach(show => show()); await flushPromises();
      const dialog = () => page.get('[role="dialog"]');
      expect(dialog().attributes('aria-label')).toBe('是否发起缴库');
      expect(dialog().text()).toContain('车/A&01'); expect(dialog().text()).toContain('SAP-1');
      expect(scanner.props('disabled')).toBe(true); expect(page.find('.object-card').exists()).toBe(false);
      scanner.vm.$emit('scan', 'BOX-2'); await flushPromises(); expect(get).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
      if (choice === '否') {
        await dialog().get('.modal-actions button').trigger('tap');
        expect(navigate).not.toHaveBeenCalled();
      } else {
        await dialog().get('.primary').trigger('tap'); await dialog().get('.primary').trigger('tap');
        expect(navigate).toHaveBeenCalledOnce();
        const [route] = navigate.mock.calls[0];
        expect(route.url).toBe('/pages/warehouse-logistics/index?vehicleCode=' + encodeURIComponent(vehicle.object.containerCode));
        route.fail(); await flushPromises();
        expect(dialog().text()).toContain('车/A&01'); expect(page.get('[role="alert"]').text()).toContain('缴库申请已成功');
        await dialog().get('.primary').trigger('tap'); navigate.mock.calls[1][0].success(); await flushPromises();
      }
      expect(page.find('[role="dialog"]').exists()).toBe(false);
      expect(scanner.props('disabled')).toBe(false); expect(submit).toHaveBeenCalledOnce();
    } finally { page.unmount(); }
  });
  it('groups a vehicle by order and shows the original boxes, panels, batch and quantities', async () => {
    const value = object('VEHICLE');
    const first = value.boxes[0];
    const panel = first.materials[0];
    first.materials.push({ ...panel, panelCode: 'PANEL-2', orderNo: 'SO-2', materialBatch: '000002' });
    first.materialQuantity = 2;
    value.boxes.push({ ...first, boxCode: 'BOX-2', materialQuantity: 1, materials: [{ ...panel, panelCode: 'PANEL-3' }] });
    value.totalMaterialQuantity = 3;
    vi.spyOn(api, 'getObject').mockResolvedValue(value);
    const wrapper = mount(ApplicationPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      wrapper.getComponent(ScanInput).vm.$emit('scan', 'CAR-1');
      await flushPromises();
      expect(wrapper.text()).toContain('按订单汇总');
      expect(wrapper.text()).toContain('按料箱汇总');
      expect(wrapper.find('.material-code').exists()).toBe(false);
      const findButton = (label: string) => wrapper.findAll('button').find(b => b.text().includes(label))!;
      await findButton('SO-1').trigger('tap');
      expect(wrapper.findAll('.material-code').map(row => row.text())).toEqual(['PANEL-1', 'PANEL-3']);
      await findButton('关闭').trigger('tap');
      await findButton('BOX-1').trigger('tap');
      await wrapper.get('.box-orders').findAll('button')[1].trigger('tap');
      expect(wrapper.findAll('.material-code').map(row => row.text())).toEqual(['PANEL-2']);
      expect(wrapper.get('[role="dialog"]').text()).toContain('批次 000002');
      expect(value.boxes[0].materials).toHaveLength(2);
    } finally { wrapper.unmount(); }
  });
});
