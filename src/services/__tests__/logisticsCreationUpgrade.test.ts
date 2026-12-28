import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { logisticsApi as api, type CreateLogisticsRequest, type LogisticsOptions, type TaskCreationResponse } from '../logistics';
import { locationBindingApi } from '../locationBinding';
import { ApiRequestError } from '../nariRequest';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';
import LogisticsPage from '../../pages/logistics-create/index.vue';
import ScanInput from '../../components/ScanInput.vue';

const hooks = vi.hoisted(() => ({ show: [] as (() => void)[], hide: [] as (() => void)[], load: [] as ((query: Record<string, string>) => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({ onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn),
  onBackPress: vi.fn(), onLoad: (fn: (query: Record<string, string>) => void) => hooks.load.push(fn) }));
const snapshot = (type: 'BOX' | 'VEHICLE' = 'VEHICLE'): LogisticsOptions => ({
  requiresVehicleScan: false, object: { containerType: type, containerCode: type === 'BOX' ? 'BOX-1' : 'CAR-1', version: 7 },
  origin: { locationCode: 'KW-1', locationName: '起始接驳位' }, vendor: type === 'BOX' ? 'HIKVISION' : 'STANDARD', taskType: 'GENERAL',
  destinations: [1, 2].map(index => ({ recommended: index === 1, location: { locationCode: 'DEST-' + index, locationName: '目标' + index,
    floorCode: 'F' + index, floorName: index === 1 ? '一层' : '二层', areaCode: 'AREA-1', areaName: '库房区', storageCode: 'S1', storageName: '入库功能区' } })), eligibility: { allowed: true }, returnLineSideEligibility: { allowed: true, reason: null }
});
const receipt = (input: CreateLogisticsRequest): TaskCreationResponse => ({ requestId: input.requestId,
  task: { taskId: '9007199254741001', taskNo: 'WL-1', version: 3, vendor: input.vendor, taskType: input.taskType,
    container: { ...input.object, version: input.version }, origin: { locationCode: input.originLocationCode, locationName: '起始接驳位' },
    destination: { locationCode: input.destinationLocationCode, locationName: '目标位置' },
    status: 'QUEUED', statusName: '待派送', triggerMode: 'MANUAL', createdTime: '2026-10-12T01:00:00Z' } });
beforeEach(() => {
  vi.spyOn(locationBindingApi, 'getContainer').mockImplementation(async code => ({
    container: { ...snapshot().object, containerCode: code }, eligibility: { allowed: true }
  }));
  hooks.show.length = hooks.hide.length = hooks.load.length = 0; vi.stubGlobal('uni', { navigateBack: vi.fn() }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('quick vehicle dispatch', () => {
  it('rejects a box even when scanned via a location, without guessing a vehicle', async () => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot('BOX'));
    const create = vi.spyOn(api, 'create');
    const flow = useLogisticsCreation();
    await flow.scan('KW-1');
    expect(flow.notice.value?.text).toContain('料箱');
    expect(flow.candidates.value).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });
  it.each(['PROCESS_ROUTE', undefined])('rejects a removed or missing task type instead of filling a default: %s', async taskType => {
    const data = snapshot(); Object.assign(data, { taskType }); vi.spyOn(api, 'getOptions').mockResolvedValue(data);
    const create = vi.spyOn(api, 'create'); const flow = useLogisticsCreation(); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]);
    expect(flow.options.value).toBeNull(); expect(flow.notice.value?.error).toBe(true); expect(create).not.toHaveBeenCalled();
  });
  it.each(['version', 'content', 'usage', 'location', 'reason', 'recommendation'])('rejects invalid query metadata without retaining partial candidates: %s', async field => {
    const data = snapshot();
    if (field === 'version') data.object.version = 2147483648;
    if (field === 'content') Object.assign(data.object, { contentState: 'EMPTY_BY_COUNT' });
    if (field === 'usage') Object.assign(data.object, { runtimeUsage: 'OTHER' });
    if (field === 'location') data.object.location = { locationCode: 'KW-1', locationName: '' };
    if (field === 'reason') data.eligibility.reason = '错'.repeat(501);
    if (field === 'recommendation') data.recommendedDestination = { ...data.destinations[0].location, locationCode: 'FOREIGN' };
    vi.spyOn(api, 'getOptions').mockResolvedValue(data); const flow = useLogisticsCreation(); await flow.scan('KW-1');
    expect(flow.options.value).toBeNull(); expect(flow.candidates.value).toHaveLength(0); expect(flow.notice.value?.error).toBe(true);
  });
  it.each(['UNKNOWN', 'EMPTY', 'LOADED', undefined] as const)('does not gate transport or fabricate a current location from actual content %s', async contentState => {
    const data = snapshot(); data.object.contentState = contentState; data.object.runtimeUsage = 'FIXTURE';
    vi.spyOn(api, 'getOptions').mockResolvedValue(data); const flow = useLogisticsCreation(); await flow.scan('KW-1');
    expect(flow.candidates.value).toHaveLength(2); expect(flow.options.value?.object?.location).toBeUndefined();
  });
  it.each([408, 503, undefined])('reuses an unchanged manually retried request for timeout/network failure %s without auto-retrying', async status => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockRejectedValue(status ? new ApiRequestError('超时', status) : new Error('网络异常'));
    const flow = useLogisticsCreation(); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]); expect(create).toHaveBeenCalledOnce();
    await flow.retry(); expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
  it.each([400])('starts a new UUID only after explicit rejection %s', async status => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockRejectedValue(new ApiRequestError('明确拒绝', status));
    const flow = useLogisticsCreation(); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]); await flow.submit(flow.candidates.value[0]);
    expect(create.mock.calls[1][0].requestId).not.toBe(create.mock.calls[0][0].requestId); expect(flow.options.value).not.toBeNull();
  });
  it('locks target changes, rescans and clearing on timeout, then clears the whole page after a successful retry', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot());
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce(new Error('超时')).mockImplementation(async input => receipt(input));
    const flow = useLogisticsCreation();
    await flow.scan('KW-1');
    const [one, two] = flow.candidates.value;
    await flow.submit(one);
    flow.clear(); await flow.submit(two); await flow.scan('CAR-2');
    expect(create).toHaveBeenCalledOnce(); expect(get).toHaveBeenCalledOnce();
    expect(flow.pending.value?.destinationLocationCode).toBe('DEST-1');
    await flow.retry();
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(flow.pending.value).toBeNull(); expect(flow.options.value).toBeNull();
    expect(flow.hint.value).toBe('请扫描起始库位或料车');
  });
  it.each(['id', 'task id', 'task version', 'container version', 'stale container', 'brand', 'type', 'origin', 'destination', 'status', 'time', 'trigger', 'pending'])('retains the page and original UUID on an invalid creation receipt: %s', async field => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockImplementation(async input => {
      const data = receipt(input);
      if (field === 'id') data.requestId = 'wrong';
      if (field === 'task id') data.task.taskId = '1e19';
      if (field === 'task version') data.task.version = 2147483648;
      if (field === 'container version') data.task.container.version = 0;
      if (field === 'stale container') data.task.container.version = input.version - 1;
      if (field === 'brand') data.task.vendor = 'HIKVISION';
      if (field === 'type') Object.assign(data.task, { taskType: 'PROCESS_ROUTE' });
      if (field === 'origin') data.task.origin.locationName = '';
      if (field === 'destination') data.task.destination.locationCode = 'FOREIGN';
      if (field === 'status') Object.assign(data.task, { status: 'CREATED' });
      if (field === 'time') data.task.createdTime = 'not a date';
      if (field === 'trigger') data.task.triggerMode = '';
      if (field === 'pending') Object.assign(data, { resultType: 'PENDING' });
      return data;
    });
    const flow = useLogisticsCreation(); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]);
    expect(flow.options.value).not.toBeNull(); expect(flow.notice.value?.error).toBe(true);
    await flow.retry(); expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
  it.each(['QUEUED', 'DISPATCHING', 'ACCEPTED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'] as const)('acknowledges a complete persisted task with status %s without equating dispatch with arrival', async status => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockImplementation(async input => ({ ...receipt(input),
      task: { ...receipt(input).task, status, statusName: status === 'UNKNOWN' ? '外部结果未知' : status } }));
    const flow = useLogisticsCreation(); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]);
    expect(flow.options.value).toBeNull(); expect(flow.notice.value?.error).toBe(false); expect(flow.notice.value?.text).not.toContain('运输完成');
    expect(create).toHaveBeenCalledOnce();
  });
  it('refreshes the shipped vehicle version and keeps line-side source diagnostics out of the creation request', async () => {
    const data = snapshot();
    data.object.version = 12;
    const options = { ...data, lineSideInboundSources: [{ boxCode: 'BOX-1', shippingOperationId: '12', shippingNo: 'SHIP-1',
      contentHash: 'a'.repeat(64), allowed: true, reason: null }] };
    vi.spyOn(api, 'getOptions').mockResolvedValue(options);
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const flow = useLogisticsCreation(); flow.setShipment('CAR-1', 'SHIP-1'); await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]);
    expect(create.mock.lastCall?.[0]).toMatchObject({ shippingNo: 'SHIP-1', version: 12 });
    expect(create.mock.lastCall?.[0]).not.toHaveProperty('lineSideInboundSources');
    expect(create.mock.lastCall?.[0]).not.toHaveProperty('lineSideInbound');
    await flow.scan('KW-1'); await flow.submit(flow.candidates.value[0]); expect(create.mock.lastCall?.[0]).not.toHaveProperty('shippingNo');
  });
  it('drops obsolete query/creation responses and does not issue writes until shown and manually submitted again', async () => {
    let resolve!: (value: LogisticsOptions) => void; const get = vi.spyOn(api, 'getOptions').mockReturnValueOnce(new Promise(done => { resolve = done; }));
    let flow = useLogisticsCreation(); const pending = flow.scan('KW-1'); flow.dispose(); resolve(snapshot()); await pending;
    expect(flow.options.value).toBeNull(); await flow.scan('KW-1'); expect(get).toHaveBeenCalledOnce();
    flow = useLogisticsCreation(); flow.resume(); get.mockResolvedValue(snapshot()); await flow.scan('KW-1'); let resolveTask!: (value: TaskCreationResponse) => void;
    const create = vi.spyOn(api, 'create').mockReturnValueOnce(new Promise(done => { resolveTask = done; }));
    const submit = flow.submit(flow.candidates.value[0]); flow.dispose(); resolveTask(receipt(create.mock.lastCall![0])); await submit;
    expect(flow.options.value).toBeNull(); expect(flow.notice.value).toBeNull(); await flow.submit(flow.candidates.value[0]); expect(create).toHaveBeenCalledOnce();
    flow = useLogisticsCreation(); flow.resume(); expect(create).toHaveBeenCalledOnce(); expect(flow.options.value).toBeNull();
  });
  it('keeps a rescan dialog over sleep, blocks background actions, then dispatches only on tapping a destination', async () => {
    vi.spyOn(api, 'getOptions').mockResolvedValueOnce(snapshot()).mockResolvedValue({ ...snapshot(),
      object: { ...snapshot().object, containerCode: 'CAR-2', version: 12 }, bindingSnapshot: 'B'.repeat(64) });
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const wrapper = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(fn => fn());
      const scan = async (code: string) => { wrapper.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises(); };
      expect(wrapper.text()).not.toMatch(/回库|确认创建|普通模式/);
      const firstInput = wrapper.getComponent(ScanInput);
      await scan('KW-1');
      firstInput.vm.$emit('update:modelValue', 'KW-1');
      await flushPromises();
      expect(wrapper.getComponent(ScanInput).props('modelValue')).toBe('');
      expect(wrapper.getComponent(ScanInput).props('placeholder')).toBe('可重扫库位或料车');
      expect(wrapper.findAll('.target')).toHaveLength(1);
      expect(wrapper.get('.storage-heading').text()).toContain('入库功能区');
      expect(wrapper.get('.target').text()).toContain('DEST-1');
      await wrapper.findAll('.floor')[1].trigger('tap');
      expect(wrapper.findAll('.floor').map(item => item.attributes('aria-expanded'))).toEqual(['false', 'true']);
      expect(wrapper.findAll('.target')).toHaveLength(1);
      expect(wrapper.get('.target').text()).toContain('DEST-2');
      await scan('CAR-2');
      expect(wrapper.get('.dialog').text()).toContain('CAR-2');
      await wrapper.get('.target').trigger('tap');
      await wrapper.get('.footer button').trigger('tap');
      hooks.hide.forEach(fn => fn()); await scan('CAR-3'); hooks.show.forEach(fn => fn());
      expect(wrapper.get('.dialog').text()).toContain('CAR-2');
      expect(wrapper.get('.source').text()).toContain('CAR-1');
      await wrapper.get('.dialog .primary').trigger('tap'); await flushPromises();
      expect(wrapper.get('.source').text()).toContain('CAR-2');
      expect(wrapper.findAll('.floor').map(item => item.attributes('aria-expanded'))).toEqual(['false', 'true']);
      expect(api.getOptions).toHaveBeenLastCalledWith('KW-1', 'CAR-2');
      expect(wrapper.get('.target').text()).toContain('DEST-2');
      expect(create).not.toHaveBeenCalled();
      await wrapper.get('.target').trigger('tap'); await flushPromises();
      expect(create.mock.lastCall?.[0]).toMatchObject({ object: { containerCode: 'CAR-2' }, version: 12, originLocationCode: 'KW-1', destinationLocationCode: 'DEST-2' });
      expect(wrapper.find('.targets').exists()).toBe(false);
      expect(wrapper.get('.source').text()).not.toMatch(/CAR-2|KW-1/);
    } finally { wrapper.unmount(); }
  });
  it('未绑定车改扫已绑定车时提示更换料车，确认后带出库位和目标，不自动发单', async () => {
    const bound = snapshot();
    vi.spyOn(api, 'getOptions').mockRejectedValueOnce(new ApiRequestError('料车未绑定库位', 400)).mockResolvedValue(bound);
    vi.mocked(locationBindingApi.getContainer)
      .mockResolvedValueOnce({ container: { ...bound.object, containerCode: 'CAR-0' }, eligibility: { allowed: true } })
      .mockResolvedValueOnce({ container: { ...bound.object, location: bound.origin }, eligibility: { allowed: true } });
    const create = vi.spyOn(api, 'create');
    const page = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(fn => fn());
      const scan = async (code: string) => { page.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises(); };
      await scan('CAR-0');
      expect(page.get('.source').text()).toContain('CAR-0');
      expect(page.getComponent(ScanInput).props('placeholder')).toBe('请补扫起始库位');
      await scan('CAR-1');
      expect(page.get('.dialog .title').text()).toBe('是否更换料车？');
      expect(page.get('.dialog').text()).not.toContain('原起始库位');
      expect(page.get('.source').text()).toContain('CAR-0');
      await page.get('.dialog .primary').trigger('tap');
      expect(page.get('.source').text()).toContain('KW-1');
      expect(page.get('.source').text()).toContain('CAR-1');
      expect(page.get('.target').text()).toContain('DEST-1');
      expect(create).not.toHaveBeenCalled();
    } finally { page.unmount(); }
  });
  it('长目标列表独立滚动，从列表末尾切换楼层后回到开头，滑动不发单', async () => {
    const data = snapshot();
    data.destinations = data.destinations.flatMap(item => Array.from({ length: 40 }, (_, index) => ({
      ...item, location: { ...item.location, locationCode: item.location.locationCode + '-' + (index + 1) }
    })));
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(data);
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const page = mount(LogisticsPage, { global: { stubs: {
      'scroll-view': { props: { scrollY: Boolean }, template: '<div :data-scroll-y="scrollY"><slot /></div>' }
    } } });
    try {
      hooks.show.forEach(fn => fn());
      page.getComponent(ScanInput).vm.$emit('scan', 'KW-1'); await flushPromises();
      const list = page.get('.list');
      expect(list.attributes('data-scroll-y')).toBe('true');
      expect(list.find('.search').exists()).toBe(false);
      expect(list.find('.footer').exists()).toBe(false);
      expect(list.findAll('.target').at(-1)?.text()).toContain('DEST-1-40');
      list.element.scrollTop = 1700;
      await list.trigger('scroll');
      await list.findAll('.floor')[1].trigger('tap');
      const next = page.get('.list');
      expect(next.element.scrollTop).toBe(0);
      expect(next.get('.target').text()).toContain('DEST-2-1');
      expect(get).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
      await next.findAll('.target').at(-1)!.trigger('tap'); await flushPromises();
      expect(create.mock.lastCall?.[0].destinationLocationCode).toBe('DEST-2-40');
    } finally { page.unmount(); }
  });
  it('空库位能查看及搜索目标，补扫料车后才可点击发起', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce({ ...snapshot(), object: null, requiresVehicleScan: true,
      eligibility: { allowed: false, reason: '请补扫' } }).mockResolvedValue({ ...snapshot(), bindingSnapshot: 'X'.repeat(64) });
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const page = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(fn => fn());
      const scan = async (code: string) => { page.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises(); };
      await scan('KW-1');
      expect(page.getComponent(ScanInput).props('placeholder')).toBe('请补扫料车');
      expect(page.get('.target').text()).toContain('预选');
      await page.get('.search input').setValue('DEST-2');
      await page.get('.target').trigger('tap');
      expect(page.get('.target').text()).toContain('已预选');
      await scan('CAR-1');
      expect(page.get('.target').text()).toContain('已预选');
      expect(page.get('.target').text()).toContain('DEST-2');
      expect(page.get('.target').attributes('disabled')).toBeUndefined();
      expect(get).toHaveBeenLastCalledWith('KW-1', 'CAR-1');
      expect(create).not.toHaveBeenCalled();
      await page.get('.target').trigger('tap'); await flushPromises();
      expect(create.mock.lastCall?.[0]).toMatchObject({ object: { containerCode: 'CAR-1' }, destinationLocationCode: 'DEST-2' });
    } finally { page.unmount(); }
  });
  it('未绑库位的发货料车只需补扫起点，点选目标后带发货单与最新快照提交', async () => {
    const data = snapshot();
    vi.mocked(locationBindingApi.getContainer).mockResolvedValueOnce({ container: data.object, eligibility: { allowed: true } })
      .mockRejectedValueOnce(new ApiRequestError('未找到容器', 404));
    const get = vi.spyOn(api, 'getOptions').mockRejectedValueOnce(new ApiRequestError('未绑定起点', 400))
      .mockResolvedValue({ ...data, bindingSnapshot: 'S'.repeat(64) });
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const page = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.load.forEach(fn => fn({ scanCode: 'CAR-1', shippingNo: 'SHIP-1' }));
      hooks.show.forEach(fn => fn()); await flushPromises();
      expect(page.getComponent(ScanInput).props('placeholder')).toBe('请补扫起始库位');
      expect(page.get('.source').text()).toContain('CAR-1');
      expect(page.find('.target').exists()).toBe(false);
      page.getComponent(ScanInput).vm.$emit('scan', 'KW-1'); await flushPromises();
      expect(get.mock.calls).toEqual([['CAR-1'], ['KW-1', 'CAR-1']]);
      expect(create).not.toHaveBeenCalled();
      await page.get('.target').trigger('tap'); await flushPromises();
      expect(create.mock.calls[0][0]).toMatchObject({ shippingNo: 'SHIP-1', originLocationCode: 'KW-1', bindingSnapshot: 'S'.repeat(64) });
    } finally { page.unmount(); }
  });

  it('发货自动查询仅接受对应车号，误匹配库位时允许重新扫码换车且不串用原发货单', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot());
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const page = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.load.forEach(fn => fn({ scanCode: 'KW-1', shippingNo: 'SHIP-1' }));
      hooks.show.forEach(fn => fn()); await flushPromises();
      expect(page.text()).toContain('与发货料车不一致');
      expect(page.find('.target').exists()).toBe(false);
      page.getComponent(ScanInput).vm.$emit('scan', 'CAR-1'); await flushPromises();
      expect(get.mock.calls).toEqual([['KW-1'], ['CAR-1']]);
      expect(page.text()).toContain('不关联原发货单');
      await page.get('.target').trigger('tap'); await flushPromises();
      expect(create.mock.calls[0][0]).not.toHaveProperty('shippingNo');
    } finally { page.unmount(); }
  });

  it('发货跳转自动按车号查起点和目标，息屏不重查，点选后关联发货单', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot());
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const wrapper = mount(LogisticsPage, { global: { stubs: { 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.load.forEach(fn => fn({ scanCode: 'CAR-1', shippingNo: 'SHIP-1' }));
      hooks.show.forEach(fn => fn()); await flushPromises();
      expect(get.mock.calls).toEqual([['CAR-1']]);
      expect(wrapper.get('.source').text()).toContain('CAR-1');
      expect(wrapper.get('.source').text()).toContain('KW-1');
      expect(wrapper.getComponent(ScanInput).props('placeholder')).toBe('可重扫库位或料车');
      expect(wrapper.find('.target').exists()).toBe(true);
      expect(create).not.toHaveBeenCalled();
      hooks.hide.forEach(fn => fn()); hooks.show.forEach(fn => fn()); await flushPromises();
      expect(get).toHaveBeenCalledOnce();
      await wrapper.get('.target').trigger('tap'); await flushPromises();
      expect(create.mock.lastCall?.[0]).toMatchObject({ shippingNo: 'SHIP-1', originLocationCode: 'KW-1' });
      expect(wrapper.get('.source').text()).not.toContain('CAR-1');
    } finally { wrapper.unmount(); }
  });
});
