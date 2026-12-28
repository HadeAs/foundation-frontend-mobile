import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ShippingPage from '../../pages/shipping/index.vue';
import ApplicationPage from '../../pages/warehouse-application/index.vue';
import ReceivingPage from '../../pages/receiving/index.vue';
import PendingReceivingPage from '../../pages/pending-receiving/index.vue';
import { pendingReceivingApi } from '../pendingReceiving';
import ScanInput from '../../components/ScanInput.vue';
import { useShipping } from '../../composables/useShipping';
import { useWarehouseApplication } from '../../composables/useWarehouseApplication';
import { useReceiving } from '../../composables/useReceiving';
import { useTrafficControl } from '../../composables/useTrafficControl';
import { shippingApi, type ShippingRequest } from '../shipping';
import { warehouseApplicationApi, type ApplicationObject } from '../warehouseApplication';
import { receivingApi, type ReceivingResult } from '../receiving';
import { trafficApi, type TrafficArea } from '../traffic';
import { ApiRequestError } from '../nariRequest';
import { AUTH_SESSION_STORAGE_KEY } from '../auth';
import { seedTestSession } from './helpers/authSession';

const hooks = vi.hoisted(() => ({ load: [] as ((query: Record<string, string>) => void)[], show: [] as (() => void)[], hide: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({ onBackPress: vi.fn(), onLoad: (fn: typeof hooks.load[number]) => hooks.load.push(fn), onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn) }));
const time = '2026-10-19T01:00:00Z';
const storage = new Map<string, unknown>();
const snapshot = (): ApplicationObject => ({ scanType: 'BOX', scanCode: 'BOX-1', object: { containerType: 'BOX', containerCode: 'BOX-1', version: 7 },
  boxes: [{ boxCode: 'BOX-1', version: 7, materialQuantity: 1, materials: [{ lineType: 'PANEL', panelCode: 'PANEL-1', materialCode: 'MAT-1', orderNo: 'SO-1', quantity: 1 }] }],
  totalMaterialQuantity: 1, eligibility: { allowed: true } });
const shippingReceipt = (input: ShippingRequest) => ({ requestId: input.requestId, object: { ...input.object, version: 9 }, shippingNo: 'SHIP-1',
  canCreateLogisticsTask: false, processedTime: time });
const applicationReceipt = (requestId: string) => ({ requestId, applicationNo: 'APPLY-1', sapDocumentNos: ['SAP-1'], wmsPendingCreated: true, processedTime: time });
beforeEach(() => {
  hooks.load.length = hooks.show.length = hooks.hide.length = 0;
  storage.clear();
  vi.stubGlobal('uni', { navigateBack: vi.fn(), getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: unknown) => storage.set(key, value) });
  seedTestSession();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe.each(['shipping', 'application'] as const)('%s external checkpoint recovery', kind => {
  function setup() {
    const get = kind === 'shipping' ? vi.spyOn(shippingApi, 'getObject').mockResolvedValue(snapshot()) : vi.spyOn(warehouseApplicationApi, 'getObject').mockResolvedValue(snapshot());
    const send = kind === 'shipping' ? vi.spyOn(shippingApi, 'submit').mockRejectedValue(new ApiRequestError('外部结果待核实', 503)) :
      vi.spyOn(warehouseApplicationApi, 'submit').mockRejectedValue(new ApiRequestError('外部结果待核实', 503));
    const create = kind === 'shipping' ? useShipping : useWarehouseApplication;
    return { get, send, create, flow: create() };
  }
  it('keeps exact UUID and old version through clear, scanning and reopening without automatic writes', async () => {
    const { flow, create, get, send } = setup(); await flow.scan('BOX-1'); await flow.submit();
    const original = JSON.parse(JSON.stringify(flow.pending.value!.input));
    flow.clear(); await flow.scan('BOX-2'); expect(get).toHaveBeenCalledTimes(kind === 'application' ? 2 : 1);
    flow.pause(); const reopened = create();
    const verify = kind === 'application' ? vi.spyOn(warehouseApplicationApi, 'verify').mockResolvedValue({ kind: 'VERIFY' }) : undefined;
    reopened.resume();
    expect(reopened.pending.value?.input).toEqual(original); expect(send).toHaveBeenCalledOnce();
    if ('verify' in reopened) {
      expect(reopened.canSubmit.value).toBe(false);
      await reopened.verify();
      expect(verify).toHaveBeenCalledOnce();
      expect(verify).toHaveBeenCalledWith(original.requestId);
      expect(send).toHaveBeenCalledOnce();
    } else {
      expect(reopened.canSubmit.value).toBe(true);
      await reopened.submit(); expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    }
    expect(reopened.pending.value?.input).toMatchObject({ version: 7 });
  });
  it.each([404, 409])('preserves an already uncertain operation when its manual follow-up returns %s', async status => {
    const { flow, send } = setup(); await flow.scan('BOX-1'); await flow.submit();
    const original = flow.pending.value!.input;
    const error = new ApiRequestError('明确失败，原记录未找到', status);
    if ('verify' in flow) {
      vi.spyOn(warehouseApplicationApi, 'verify').mockRejectedValue(error);
      await flow.verify(); expect(send).toHaveBeenCalledOnce();
    } else {
      send.mockRejectedValue(error); await flow.submit(); expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    }
    expect(flow.pending.value?.input).toEqual(original);
  });
  it('settles a valid late success without restoring a closed page', async () => {
    const { flow, create } = setup(); await flow.scan('BOX-1');
    let release!: () => void;
    if (kind === 'shipping') vi.mocked(shippingApi.submit).mockImplementation(input => new Promise(resolve => { release = () => resolve(shippingReceipt(input)); }));
    else vi.mocked(warehouseApplicationApi.submit).mockImplementation((_object, _version, id) => new Promise(resolve => { release = () => resolve(applicationReceipt(id!)); }));
    const work = flow.submit(); flow.dispose(); release(); await work;
    expect(flow.object.value).toBeNull(); expect(flow.notice.value).toBeNull(); expect(create().pending.value).toBeNull();
  });
  it('does not POST if the original request cannot be saved', async () => {
    const { flow, send } = setup(); await flow.scan('BOX-1');
    vi.spyOn(uni, 'setStorageSync').mockImplementation(() => { throw new Error('disk full'); });
    await flow.submit(); expect(send).not.toHaveBeenCalled(); expect(flow.storageError.value).toBeTruthy(); expect(flow.canSubmit.value).toBe(false);
  });
  it('preserves the saved request if recording completion fails', async () => {
    const { flow, create } = setup(); await flow.scan('BOX-1'); await flow.submit(); const original = flow.pending.value!.input;
    if (kind === 'shipping') vi.mocked(shippingApi.submit).mockImplementation(async input => shippingReceipt(input));
    else vi.spyOn(warehouseApplicationApi, 'verify').mockResolvedValue({ kind: 'SUCCEEDED', receipt: applicationReceipt(original.requestId) });
    vi.spyOn(uni, 'setStorageSync').mockImplementation((key, value) => { if (value === null) throw new Error('disk full'); storage.set(key, value); });
    if ('verify' in flow) await flow.verify();
    else { await flow.submit(); expect(flow.object.value).not.toBeNull(); }
    expect(flow.storageError.value).toBeTruthy();
    expect(create().pending.value?.input).toEqual(original);
  });
  it('isolates pending records by account and environment and rejects writes from the old page', async () => {
    const { flow, create, send } = setup(); await flow.scan('BOX-1'); await flow.submit();
    seedTestSession('another-user'); flow.resume(); await flow.submit(); expect(send).toHaveBeenCalledOnce(); expect(create().pending.value).toBeNull();
    seedTestSession();
    const session = uni.getStorageSync(AUTH_SESSION_STORAGE_KEY); uni.setStorageSync(AUTH_SESSION_STORAGE_KEY, { ...session, baseUrl: 'https://another.example' });
    expect(create().pending.value).toBeNull();
    seedTestSession(); expect(create().pending.value).not.toBeNull();
  });
  it('keeps corrupt stored records and permits only local re-reading until repaired', async () => {
    const { flow, create, send } = setup(); await flow.scan('BOX-1'); await flow.submit();
    const key = [...storage.keys()].find(key => key.startsWith(kind === 'shipping' ? 'foundation.shipping.real.' : 'foundation.warehouse-applications.real.'))!;
    const valid = storage.get(key); storage.set(key, { invalid: true });
    const reopened = create(); expect(reopened.storageError.value).toBeTruthy(); await reopened.scan('BOX-1'); await reopened.submit();
    expect(send).toHaveBeenCalledOnce(); expect(storage.get(key)).toEqual({ invalid: true });
    storage.set(key, valid); reopened.resume(); expect(reopened.storageError.value).toBe(''); expect(reopened.pending.value).not.toBeNull();
  });
});

it.each(['SAP部分成功，等待核实', 'MES_REJECTED，未产生外部效果'])('does not derive warehouse application recovery from an error message: %s', async message => {
  vi.spyOn(warehouseApplicationApi, 'getObject').mockResolvedValue(snapshot());
  const send = vi.spyOn(warehouseApplicationApi, 'submit').mockRejectedValue(new ApiRequestError(message, 409));
  const flow = useWarehouseApplication(); await flow.scan('BOX-1'); await flow.submit(); await flow.submit();
  expect(send).toHaveBeenCalledOnce(); expect(flow.pending.value).not.toBeNull();
});

const receiving = (version = 7): ReceivingResult => ({ object: snapshot().object, boxes: snapshot().boxes, totalMaterialQuantity: 1,
  task: { taskId: '101', taskNo: 'WL-1', version, object: snapshot().object, status: 'PENDING', statusName: '待接收', createdTime: time,
    totalBoxCount: 1, receivedBoxCount: 0, eligibility: { allowed: true } } });

it('enables partial not-shelving from the vehicle picker and submits only the selected detail in the page', async () => {
  const car = { applicationId: '35', applicationNo: 'JK-35', version: 5, object: { containerType: 'VEHICLE' as const, containerCode: 'CAR-35', version: 1 },
    status: 'PARTIAL', statusName: '部分接收', createdTime: time, totalBoxCount: 4, receivedBoxCount: 1 };
  const page = { records: [car], current: 1, size: 20, total: 1, pages: 1 };
  const list = vi.spyOn(pendingReceivingApi, 'query').mockResolvedValue(page);
  vi.spyOn(pendingReceivingApi, 'options').mockResolvedValue({ ...car, boxes: [
    { warehouseRecordBoxId: '71', boxCode: 'BOX-1', selectable: true },
    { warehouseRecordBoxId: '72', boxCode: 'BOX-2', selectable: true },
    { warehouseRecordBoxId: '73', boxCode: 'BOX-3', selectable: false, reason: '待复核' }
  ] });
  const send = vi.spyOn(pendingReceivingApi, 'notShelve').mockResolvedValue({ affectedBoxCount: 1 });
  const slot = { template: '<div><slot /></div>' };
  const view = mount(PendingReceivingPage, { global: { stubs: { 'scroll-view': slot, 'checkbox-group': slot, checkbox: true } } });
  hooks.show.forEach(fn => fn()); await flushPromises();
  await view.get('.box-picker-button').trigger('tap'); await flushPromises();
  const dialog = view.get('[aria-label="选择箱子"]');
  expect(dialog.get('[value="73"]').attributes('disabled')).toBeDefined(); expect(dialog.text()).toContain('待复核');
  dialog.get('[value="72"]').element.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { value: ['72'] } }));
  await dialog.get('.picker-actions button:last-child').trigger('tap');
  expect(view.get('.box-picker-button').attributes('aria-checked')).toBe('mixed');
  await view.get('.footer .danger').trigger('tap');
  const confirmation = view.get('[aria-label="确认不予上架"]');
  expect(confirmation.text()).toContain('BOX-2'); expect(confirmation.text()).not.toContain('BOX-1');
  await confirmation.get('textarea').setValue('来料待检');
  expect(confirmation.get('.danger').attributes('disabled')).toBeUndefined();
  await confirmation.get('.danger').trigger('tap'); await flushPromises();
  expect(send).toHaveBeenCalledWith({ requestId: expect.any(String), reason: '来料待检', items: [{ applicationId: '35', version: 5, boxDetailIds: ['72'] }] });
  expect(list).toHaveBeenCalledTimes(2); expect(view.get('.box-picker-button').attributes('aria-checked')).toBe('false');
  view.unmount();
});

it('清单选定申请后用原扫码查固定明细，核对物料再按申请接收', async () => {
  const detail = receiving();
  const { taskId, taskNo, eligibility, ...progress } = detail.task!;
  const application = { ...progress, applicationId: '9007199254741003', applicationNo: 'JK-3', totalBoxCount: 2,
    object: { containerType: 'VEHICLE' as const, containerCode: 'CAR-1', version: 2 } };
  detail.task = { ...application, eligibility, version: 9 };
  vi.spyOn(pendingReceivingApi, 'query').mockResolvedValue({ records: [application], size: 20, current: 1, pages: 1, total: 1 });
  const vehicle = { ...detail, object: application.object, boxes: [...detail.boxes, { boxCode: 'BOX-2', version: 2, materialQuantity: 3,
    materials: [{ lineType: 'QUANTITY' as const, orderNo: 'SO-02', materialCode: 'MAT-02', quantity: 3 }] }], totalMaterialQuantity: 4 };
  const query = vi.spyOn(receivingApi, 'scanApplication').mockResolvedValue({
    object: detail.object, task: detail.task,
    pendingBoxDetailIds: ['702', '701'], pendingBoxCount: 2, pendingMaterialQuantity: 4, totalMaterialQuantity: 4,
    boxes: vehicle.boxes.map((box, index) => ({ ...box, status: 'PENDING', warehouseRecordBoxId: String(701 + index) }))
  });
  const materials = vi.spyOn(receivingApi, 'getMaterials');
  const confirm = vi.spyOn(receivingApi, 'confirm').mockImplementation(async input => ({ applicationId: application.applicationId,
    requestId: input.requestId, object: input.object, version: 10, affectedCount: 2, processedTime: time }));
  const navigateTo = vi.fn();
  vi.stubGlobal('uni', { ...uni, navigateTo });
  const slot = { template: '<div><slot /></div>' };
  const options = { global: { stubs: { 'scroll-view': slot, 'checkbox-group': slot, checkbox: true } } };
  const details = vi.spyOn(pendingReceivingApi, 'details').mockResolvedValue({ current: 1, size: 100, total: 1, pages: 1,
    records: [{ materialCode: 'MAT-01', orderNo: 'SO-07', quantity: 4 }] });
  const list = mount(PendingReceivingPage, options);
  hooks.show.forEach(fn => fn()); await flushPromises();
  expect(list.get('.app-nav__title').text()).toBe('缴库待接收');
  expect(list.text()).toContain('JK-3');
  expect(list.find('.view-application').exists()).toBe(false);
  expect(details).not.toHaveBeenCalled();
  await list.get('.detail-link').trigger('tap'); await flushPromises();
  expect(details).toHaveBeenCalledWith(application.applicationId, 1);
  expect(list.get('[role="dialog"]').text()).toContain('MAT-01');
  expect(list.get('[role="dialog"]').text()).toContain('订单 SO-07 · 4 件');
  await list.get('.detail-close').trigger('tap');
  expect(list.get('.footer button').attributes('disabled')).toBeDefined();
  hooks.load.forEach(fn => fn({ scanCode: 'BOX-1' })); await flushPromises();
  expect(list.find('.footer').exists()).toBe(false);
  expect(list.find('.detail-link').exists()).toBe(false);
  await list.get('.view-application').trigger('tap');
  const url = new URL(navigateTo.mock.calls[0][0].url, 'https://example.test');
  expect(url.pathname).toBe('/pages/receiving/index');
  expect(query).not.toHaveBeenCalled();
  list.unmount(); hooks.load.length = hooks.show.length = hooks.hide.length = 0;

  const page = mount(ReceivingPage, options);
  hooks.load.forEach(fn => fn(Object.fromEntries(url.searchParams))); hooks.show.forEach(fn => fn()); await flushPromises();
  expect(query).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalledWith('BOX-1', application.applicationId);
  expect(page.get('.app-nav__title').text()).toBe('缴库接收');
  expect(page.text()).toContain('JK-3');
  expect(page.text()).not.toContain('清空WMS历史');
  expect(page.get('.object-card').text()).toContain('待接收物料4 / 4 件');
  expect(page.get('.footer .primary').text()).toBe('确认接收（2 箱）');
  expect(page.findAll('.box-row').map(row => row.text())).toEqual(['BOX-1已扫待接收 · 1 件物料查看物料 ›', 'BOX-2待接收 · 3 件物料查看物料 ›']);
  await page.findAll('.box-row')[1].trigger('tap'); await flushPromises();
  expect(materials).not.toHaveBeenCalled();
  expect(page.get('.detail-modal').text()).toContain('MAT-02');
  await page.get('.detail-footer button').trigger('tap');
  expect(confirm).not.toHaveBeenCalled();
  await page.get('.footer .primary').trigger('tap'); await flushPromises();
  expect(confirm.mock.calls[0][0]).toEqual({ requestId: expect.any(String), applicationId: application.applicationId,
    version: 9, object: { containerType: 'BOX', containerCode: 'BOX-1' }, pendingBoxDetailIds: ['702', '701'] });
  expect(page.text()).toContain('接收完成');
  page.unmount();
});
it('扫车匹配多单时在当前页选一单，核对车外料箱，按当前车码提交完整待收集', async () => {
  const object = { containerType: 'VEHICLE' as const, containerCode: 'LC03', version: 41 };
  const choices = [{ applicationId: '11', applicationNo: 'JK-11' }, { applicationId: '12', applicationNo: 'JK-12' }];
  const options = { object, boxes: [], totalMaterialQuantity: 0, applicationChoices: choices };
  const scan = vi.spyOn(receivingApi, 'scanApplication').mockResolvedValueOnce(options).mockResolvedValueOnce(options)
    .mockResolvedValueOnce({ object, task: { ...receiving().task!, taskId: undefined, taskNo: undefined, ...choices[1], version: 6 },
      boxes: [{ ...receiving().boxes[0], status: 'PENDING', warehouseRecordBoxId: '9007199254741001' }],
      pendingBoxDetailIds: ['9007199254741001'], pendingBoxCount: 1, pendingMaterialQuantity: 1, totalMaterialQuantity: 1 });
  const confirm = vi.spyOn(receivingApi, 'confirm').mockImplementation(async input => ({
    requestId: input.requestId, applicationId: '12', object: input.object, version: 7, affectedCount: 1, processedTime: time
  }));
  const wrapper = mount(ReceivingPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
  try {
    hooks.show.forEach(fn => fn());
    wrapper.getComponent(ScanInput).vm.$emit('scan', 'LC03'); await flushPromises();
    const modal = wrapper.get('[aria-label="选择缴库申请"]');
    expect(modal.text()).toContain('JK-11'); expect(modal.text()).toContain('JK-12');
    expect(wrapper.get('.footer .primary').attributes('disabled')).toBeDefined();
    await modal.get('button:last-child:not(.choice)').trigger('tap'); await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.getComponent(ScanInput).vm.$emit('scan', 'LC03'); await flushPromises();
    await wrapper.findAll('.choice')[1].trigger('tap'); await flushPromises();
    expect(scan).toHaveBeenLastCalledWith('LC03', '12'); expect(confirm).not.toHaveBeenCalled();
    expect(wrapper.get('.object-card').text()).toContain('扫描车码LC03');
    expect(wrapper.text()).toContain('车外料箱'); expect(wrapper.text()).not.toContain('已扫');
    await wrapper.get('.footer .primary').trigger('tap'); await flushPromises();
    expect(confirm.mock.calls[0][0]).toEqual({ requestId: expect.any(String), object: { containerType: 'VEHICLE', containerCode: 'LC03' },
      applicationId: '12', version: 6, pendingBoxDetailIds: ['9007199254741001'] });
    expect(wrapper.text()).toContain('是否解绑车与位置关系');
  } finally { wrapper.unmount(); }
});

it('无车多箱只收余箱，冲突后重新核对，结果未明时只重试原整单请求', async () => {
  const applicationId = '1901';
  const statuses = ['RECEIVED', 'PENDING', 'PENDING', 'NOT_SHELVED'] as const;
  const scan = vi.spyOn(receivingApi, 'scanApplication').mockResolvedValue({
    object: { containerType: 'BOX', containerCode: 'BOX-2', version: 5 },
    task: { ...receiving().task!, taskId: undefined, taskNo: undefined, applicationId, applicationNo: 'JK-1901', version: 7,
      status: 'PARTIAL', totalBoxCount: 4, receivedBoxCount: 1 },
    pendingBoxDetailIds: ['11', '12'], pendingBoxCount: 2, pendingMaterialQuantity: 2, totalMaterialQuantity: 4,
    boxes: statuses.map((status, index) => ({ version: 5, warehouseRecordBoxId: String(index + 10), boxCode: 'BOX-' + (index + 1), status, materialQuantity: 1,
      materials: [{ lineType: 'PANEL', panelCode: 'P-' + index, materialCode: 'MAT', orderNo: 'SO', quantity: 1 }] }))
  });
  const confirm = vi.spyOn(receivingApi, 'confirm').mockRejectedValueOnce(new ApiRequestError('范围变化', 409))
    .mockRejectedValueOnce(new ApiRequestError('待核实', 503)).mockImplementation(async input => ({
      applicationId, requestId: input.requestId, object: input.object,
      version: input.version + 1, affectedCount: 2, processedTime: time
    }));
  const wrapper = mount(ReceivingPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
  try {
    hooks.show.forEach(fn => fn());
    wrapper.getComponent(ScanInput).vm.$emit('scan', 'BOX-2'); await flushPromises();
    expect(wrapper.findAll('.box-row')).toHaveLength(4);
    expect(wrapper.text()).toContain('已接收'); expect(wrapper.text()).toContain('不予上架');
    expect(wrapper.get('.footer .primary').text()).toBe('确认接收（2 箱）');
    await wrapper.get('.footer .primary').trigger('tap'); await flushPromises();
    await wrapper.get('.recheck').trigger('tap'); await flushPromises();
    expect(scan).toHaveBeenLastCalledWith('BOX-2', applicationId); expect(confirm).toHaveBeenCalledOnce();
    expect(wrapper.get('[aria-label="核实原接收请求"]').text()).toContain('待接收 2 箱');
    await wrapper.get('.modal-actions .danger').trigger('tap'); await flushPromises();
    expect(wrapper.get('.footer .primary').attributes('disabled')).toBeDefined();
    wrapper.getComponent(ScanInput).vm.$emit('scan', 'BOX-2'); await flushPromises();
    await wrapper.get('.footer .primary').trigger('tap'); await flushPromises();
    expect(wrapper.get('.pending-submission').text()).toContain('本次接收 2 箱');
    expect(wrapper.get('.footer .primary').text()).toBe('重试接收');
    await wrapper.get('.footer .primary').trigger('tap'); await flushPromises();
    expect(confirm.mock.calls[2]).toEqual(confirm.mock.calls[1]);
    expect(wrapper.text()).toContain('接收完成，共 2 箱');
  } finally { wrapper.unmount(); }
});
describe('WMS cleanup version refresh', () => {
  beforeEach(() => { vi.spyOn(receivingApi, 'scanApplication').mockResolvedValue({ object: receiving().object, boxes: [], totalMaterialQuantity: 0 }); });
  it('does not consider a newer received task proof that an uncertain cleanup was rolled back', async () => {
    const fresh = receiving(99); Object.assign(fresh.task!, { status: 'RECEIVED', statusName: '已接收', receivedBoxCount: 1 });
    vi.spyOn(receivingApi, 'query').mockResolvedValueOnce(receiving()).mockResolvedValue(fresh);
    const send = vi.spyOn(receivingApi, 'clearWms').mockRejectedValueOnce(new ApiRequestError('明确失败或提交未知', 503))
      .mockRejectedValueOnce(new ApiRequestError('SENDING，待核实', 409));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true);
    const original = flow.pending.value!.input;
    expect(flow.result.value?.task?.version).toBe(99); expect(flow.pending.value?.input.version).toBe(7);
    flow.askClearWms(); await flow.submit(true); expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(flow.pending.value?.input).toEqual(original); expect(flow.canReceive.value).toBe(false);
  });
  it('refreshes the same scope and finishes cleanup replay without operationNo using the original version and UUID', async () => {
    const query = vi.spyOn(receivingApi, 'query').mockResolvedValueOnce(receiving()).mockResolvedValueOnce(receiving(9)).mockResolvedValueOnce(receiving(11));
    const send = vi.spyOn(receivingApi, 'clearWms').mockRejectedValueOnce(new ApiRequestError('清理结果未知', 503)).mockImplementationOnce(async input =>
      ({ requestId: input.requestId, affectedCount: 1, processedTime: time }));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true);
    expect(query.mock.lastCall).toEqual(['BOX-1', '101']); expect(flow.result.value?.task?.version).toBe(9);
    expect(flow.canReceive.value).toBe(false); expect(flow.pending.value?.input.version).toBe(7);
    flow.pause(); const reopened = useReceiving(); reopened.resume(); expect(send).toHaveBeenCalledOnce();
    reopened.askClearWms(); await reopened.submit(true); expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(query.mock.lastCall).toEqual(['BOX-1', '101']); expect(reopened.result.value).toBeNull(); expect(reopened.pending.value).toBeNull();
  });
  it('does not keep a writable stale snapshot when the post-cleanup task refresh fails', async () => {
    const query = vi.spyOn(receivingApi, 'query').mockResolvedValueOnce(receiving()).mockRejectedValueOnce(new Error('查询失败'));
    vi.spyOn(receivingApi, 'clearWms').mockRejectedValue(new ApiRequestError('WMS不可用', 503));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true);
    expect(query.mock.lastCall).toEqual(['BOX-1', '101']); expect(flow.result.value).toBeNull(); expect(flow.canReceive.value).toBe(false);
    expect(flow.pending.value?.input.version).toBe(7); expect(flow.notice.value?.text).toContain('任务刷新失败');
  });
});

const region = (version = 7, status: 'FREE' | 'OCCUPIED' = 'FREE'): TrafficArea => ({ areaCode: 'TC-1', areaName: '区域', version, status });
const regions = (item = region()) => ({ records: [item], total: 1, current: 1, size: 20, pages: 1 });
describe('traffic receipt refresh', () => {
  it('uses freshly queried state/version for the next action instead of a replayed receipt', async () => {
    const query = vi.spyOn(trafficApi, 'query').mockResolvedValueOnce(regions()).mockResolvedValueOnce(regions(region(12, 'OCCUPIED'))).mockResolvedValueOnce(regions(region(13)));
    const send = vi.spyOn(trafficApi, 'act').mockResolvedValueOnce(region(8, 'OCCUPIED')).mockResolvedValueOnce(region(13));
    const flow = useTrafficControl(); await flow.query(); flow.open(flow.items.value[0]); await flow.confirm();
    expect(query).toHaveBeenCalledTimes(2); expect(flow.items.value[0].version).toBe(12);
    flow.open(flow.items.value[0]); await flow.confirm(); expect(send.mock.calls[1][2].version).toBe(12); expect(send.mock.calls[1][1]).toBe('release');
  });
  it('blocks another action until the required refresh succeeds and does not repeat the write', async () => {
    vi.spyOn(trafficApi, 'query').mockResolvedValueOnce(regions()).mockRejectedValueOnce(new Error('刷新失败')).mockResolvedValueOnce(regions(region(12, 'OCCUPIED')));
    const send = vi.spyOn(trafficApi, 'act').mockResolvedValue(region(8, 'OCCUPIED'));
    const flow = useTrafficControl(); await flow.query(); flow.open(flow.items.value[0]); await flow.confirm();
    expect(flow.needsRefresh.value).toBe(true); flow.open(flow.items.value[0]); await flow.confirm(); expect(send).toHaveBeenCalledOnce();
    await flow.retry(); expect(flow.needsRefresh.value).toBe(false); expect(flow.items.value[0].version).toBe(12);
  });
});

it.each(['shipping', 'application', 'cleanup', 'receiving'] as const)('restores the %s pending card with menu-specific scan controls and an explicit follow-up', async kind => {
  let page;
  let send;
  if (kind === 'cleanup') {
    page = ReceivingPage;
    vi.spyOn(receivingApi, 'scanApplication').mockResolvedValue({ object: receiving().object, boxes: [], totalMaterialQuantity: 0 });
    vi.spyOn(receivingApi, 'query').mockResolvedValue(receiving());
    send = vi.spyOn(receivingApi, 'clearWms').mockRejectedValue(new ApiRequestError('待核实', 503));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true); flow.pause();
  } else if (kind === 'receiving') {
    page = ReceivingPage;
    vi.spyOn(receivingApi, 'scanApplication').mockResolvedValue({ object: receiving().object, boxes: [], totalMaterialQuantity: 0 });
    vi.spyOn(receivingApi, 'query').mockResolvedValue(receiving());
    send = vi.spyOn(receivingApi, 'confirm').mockRejectedValue(new ApiRequestError('待核实', 503));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit(); flow.pause();
  } else if (kind === 'shipping') {
    page = ShippingPage;
    vi.spyOn(shippingApi, 'getObject').mockResolvedValue(snapshot());
    send = vi.spyOn(shippingApi, 'submit').mockRejectedValue(new ApiRequestError('待核实', 503));
    const flow = useShipping(); await flow.scan('BOX-1'); await flow.submit(); flow.pause();
  } else {
    page = ApplicationPage;
    vi.spyOn(warehouseApplicationApi, 'getObject').mockResolvedValue(snapshot());
    send = vi.spyOn(warehouseApplicationApi, 'submit').mockRejectedValue(new ApiRequestError('待核实', 409));
    const flow = useWarehouseApplication(); await flow.scan('BOX-1'); await flow.submit(); flow.pause();
  }
  const wrapper = mount(page, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
  hooks.show.forEach(fn => fn()); await flushPromises();
  expect(wrapper.get('.pending-submission').text()).toContain('BOX-1');
  expect(wrapper.findComponent(ScanInput).props('disabled')).toBe(kind !== 'application');
  expect(wrapper.get('.footer button').attributes('disabled') !== undefined).toBe(kind !== 'application');
  expect(wrapper.get('.nav-back').attributes('disabled')).toBeUndefined();
  await wrapper.get('.nav-back').trigger('tap'); expect(uni.navigateBack).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  if (kind === 'application') {
    const verify = vi.spyOn(warehouseApplicationApi, 'verify').mockResolvedValue({ kind: 'VERIFY' });
    expect(wrapper.get('.footer .primary').text()).toBe('核实原请求');
    await wrapper.get('.footer .primary').trigger('tap'); await flushPromises();
    expect(verify).toHaveBeenCalledWith(send.mock.calls[0][2]);
    expect(send).toHaveBeenCalledOnce();
    wrapper.unmount();
    return;
  }
  if (kind === 'cleanup') {
    await wrapper.get('.footer .danger').trigger('tap');
    expect(wrapper.get('.modal-content').text()).toContain('可能影响同箱其他申请');
    expect(send).toHaveBeenCalledOnce();
    await wrapper.get('.modal-actions .danger').trigger('tap');
  } else {
    if (kind === 'receiving') {
      expect(wrapper.get('.footer .primary').text()).toBe('重试接收');
      expect(wrapper.get('.footer .danger').attributes('disabled')).toBeDefined();
    }
    await wrapper.get('.footer .primary').trigger('tap');
  }
  await flushPromises(); expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]); wrapper.unmount();
});
