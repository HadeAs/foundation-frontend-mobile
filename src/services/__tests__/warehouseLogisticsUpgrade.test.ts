import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { warehouseLogisticsApi as api, type WarehouseLogisticsOptions, type WarehouseLogisticsRequest } from '../warehouseLogistics';
import { warehouseApplicationApi, type BoxMaterials } from '../warehouseApplication';
import type { TaskCreationResponse } from '../logistics';
import { locationBindingApi as locations } from '../locationBinding';
import { ApiRequestError } from '../nariRequest';
import { useWarehouseLogistics } from '../../composables/useWarehouseLogistics';
import WarehousePage from '../../pages/warehouse-logistics/index.vue';
import ScanInput from '../../components/ScanInput.vue';

const hooks = vi.hoisted(() => ({ load: [] as ((query: Record<string, string>) => void)[], show: [] as (() => void)[], hide: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({ onBackPress: vi.fn(), onLoad: (fn: typeof hooks.load[number]) => hooks.load.push(fn),
  onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn) }));
const snapshot = (): WarehouseLogisticsOptions => {
  const destinations = [1, 2].map(index => ({ location: { locationCode: 'DEST-' + index, locationName: '库房接驳位' + index,
    floorCode: 'F1', floorName: '一层', areaCode: 'AREA-' + index, areaName: '库房区' + index, storageCode: 'S' + index, storageName: '入库区' + index }, recommended: index === 2 }));
  return { requiresVehicleScan: false, object: { containerType: 'VEHICLE', containerCode: 'CAR-1', version: 7 }, origin: { locationCode: 'SOURCE-1', locationName: '来源位置' },
    vendor: 'STANDARD', taskType: 'GENERAL', destinations, recommendedDestination: destinations[1].location, eligibility: { allowed: true },
    boxes: [{ boxCode: 'BOX-1', version: 7, materialQuantity: 1, materials: [{ lineType: 'PANEL', panelCode: 'MU-1', orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 1 }] },
      { boxCode: 'BOX-2', version: 8, materialQuantity: 3, materials: [{ lineType: 'QUANTITY', orderNo: 'SO-2', materialCode: 'MAT-2', quantity: 3, materialBatch: '000019' }] }], totalMaterialQuantity: 4 };
};
const materials = (): BoxMaterials => ({ box: { containerType: 'BOX', containerCode: 'BOX-1', version: 31, contentState: 'UNKNOWN' }, sourceSystem: 'LES',
  materials: [{ lineType: 'PANEL', panelCode: 'MU-DETAIL', orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 1, materialBatch: '000019' }], totalQuantity: 1 });
const receipt = (input: WarehouseLogisticsRequest): TaskCreationResponse => ({ requestId: input.requestId, task: {
  taskId: '9007199254741001', taskNo: 'WH-1', version: 3, vendor: 'STANDARD', taskType: 'GENERAL',
  container: { ...input.object, version: input.version }, origin: { locationCode: 'SOURCE-1', locationName: '实际起始位' },
  destination: { locationCode: input.destinationLocationCode, locationName: '实际目标位' }, status: 'QUEUED', statusName: '待派送', triggerMode: 'MANUAL', createdTime: '2026-10-12T01:00:00Z'
} });
function refreshed(code = 'CAR-2', version = 8, boxCode = 'BOX-NEW'): WarehouseLogisticsOptions {
  const data = snapshot();
  return { ...data, object: { ...data.object, containerCode: code, version, location: { locationCode: 'OTHER', locationName: '原库位' } },
    boxes: [{ ...data.boxes[1], boxCode }], totalMaterialQuantity: 3, bindingSnapshot: String(version).padStart(64, 'X') };
}
const empty = () => ({ ...snapshot(), requiresVehicleScan: true, object: undefined, boxes: [], totalMaterialQuantity: 0,
  eligibility: { allowed: false, reason: '请补扫载具' }, recommendedDestination: undefined,
  destinations: snapshot().destinations.map(row => ({ ...row, recommended: false })) });
beforeEach(() => {
  hooks.load.length = hooks.show.length = hooks.hide.length = 0;
  vi.stubGlobal('uni', { navigateBack: vi.fn() });
  vi.spyOn(locations, 'getLocation'); vi.spyOn(locations, 'getContainer').mockImplementation(async code => {
    if (code.startsWith('SOURCE-')) throw new ApiRequestError('未找到容器', 404);
    return { container: { ...snapshot().object, containerCode: code }, eligibility: { allowed: true } };
  }); vi.spyOn(warehouseApplicationApi, 'getObject');
  vi.spyOn(locations, 'bind'); vi.spyOn(locations, 'rebind'); vi.spyOn(locations, 'unbind');
});
afterEach(() => {
  for (const unused of [locations.getLocation, warehouseApplicationApi.getObject, locations.bind, locations.unbind, locations.rebind])
    expect(unused).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('warehouse logistics 2026-10-12.1', () => {
  it('accepts optional display fields, preserves textual batches and defaults only to the unique backend recommendation', async () => {
    const data = snapshot(); vi.spyOn(api, 'getOptions').mockResolvedValue(data); const flow = useWarehouseLogistics(); await flow.scan(' SOURCE-1 ');
    expect(flow.options.value).toBe(data); expect(flow.destination.value?.locationCode).toBe('DEST-2'); expect(flow.options.value?.boxes[1].materials[0].materialBatch).toBe('000019');
    expect(flow.options.value?.object?.location).toBeUndefined(); expect(flow.canSubmit.value).toBe(true); expect(flow.scanType.value).toBe('LOCATION');
  });
  it.each(['EMPTY', 'LOADED', 'UNKNOWN', undefined] as const)('does not infer physical content or eligibility from zero material rows: %s', async contentState => {
    const data = snapshot(); data.object.contentState = contentState; data.object.runtimeUsage = 'FIXTURE'; data.boxes = []; data.totalMaterialQuantity = 0;
    vi.spyOn(api, 'getOptions').mockResolvedValue(data); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); expect(flow.canSubmit.value).toBe(true);
    expect(flow.options.value?.object?.contentState).toBe(contentState); expect(flow.options.value?.object?.location).toBeUndefined();
  });
  it.each(['type', 'version', 'content', 'usage', 'object name', 'object location', 'origin', 'line name', 'unit', 'batch', 'panel quantity', 'duplicate panel', 'line type', 'candidate type', 'recommended metadata', 'missing storage', 'wrong storage', 'reason'])('rejects malformed full scan data rather than displaying a partial snapshot: %s', async field => {
    const data = snapshot();
    if (field === 'type') Object.assign(data, { taskType: 'PROCESS_ROUTE' });
    if (field === 'version') data.object.version = 2147483648;
    if (field === 'content') Object.assign(data.object, { contentState: 'EMPTY_BY_COUNT' });
    if (field === 'usage') Object.assign(data.object, { runtimeUsage: 'OTHER' });
    if (field === 'object name') data.object.containerName = '';
    if (field === 'object location') data.object.location = { locationCode: 'SOURCE-1', locationName: '' };
    if (field === 'origin') data.origin.locationType = '';
    if (field === 'line name') data.boxes[0].materials[0].materialName = '';
    if (field === 'unit') data.boxes[0].materials[0].unit = '';
    if (field === 'batch') Object.assign(data.boxes[0].materials[0], { materialBatch: 19 });
    if (field === 'panel quantity') { data.boxes[0].materials[0].quantity = data.boxes[0].materialQuantity = 2; data.totalMaterialQuantity = 5; }
    if (field === 'duplicate panel') { data.boxes[1].materials = [{ ...data.boxes[0].materials[0] }]; data.boxes[1].materialQuantity = 1; data.totalMaterialQuantity = 2; }
    if (field === 'line type') data.boxes[1].materials[0].panelCode = 'FAKE';
    if (field === 'candidate type') data.destinations[0].location.locationType = '';
    if (field === 'missing storage') data.destinations[0].location.storageName = '';
    if (field === 'wrong storage') data.recommendedDestination = { ...data.recommendedDestination!, storageCode: 'S1' };
    if (field === 'recommended metadata') data.recommendedDestination = { ...data.recommendedDestination!, locationType: '' };
    if (field === 'reason') data.eligibility.reason = '坏'.repeat(501);
    vi.spyOn(api, 'getOptions').mockResolvedValue(data); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1');
    expect(flow.options.value).toBeNull(); expect(flow.destination.value).toBeNull(); expect(flow.canSubmit.value).toBe(false); expect(flow.notice.value?.error).toBe(true);
  });
  it('treats a box-bound location and denied scan as failure, keeping no stale object or target', async () => {
    const data = snapshot(); const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, object: { containerType: 'BOX', containerCode: 'BOX-1', version: 7 } })
      .mockResolvedValueOnce({ ...data, eligibility: { allowed: false, reason: '后端不允许原因'.repeat(70) } });
    const create = vi.spyOn(api, 'create'); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); flow.clear(); await flow.scan('SOURCE-1'); await flow.submit();
    expect(flow.notice.value?.text).toContain('料箱，不允许缴库'); expect(flow.options.value).toBeNull(); expect(create).not.toHaveBeenCalled();
    await flow.scan('SOURCE-1'); expect(flow.notice.value?.text).toBe('后端不允许原因'.repeat(70)); expect(flow.options.value).toBeNull(); expect(get).toHaveBeenCalledTimes(3);
  });
  it('keeps readonly details and their new box version out of the original submission snapshot', async () => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const get = vi.spyOn(api, 'getMaterials').mockResolvedValue(materials());
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input)); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1');
    const source = flow.options.value; await flow.openMaterials('BOX-1'); expect(get).toHaveBeenCalledWith('BOX-1'); expect(flow.detail.value?.box.version).toBe(31);
    await flow.submit(); expect(create).not.toHaveBeenCalled(); flow.closeMaterials(); expect(flow.options.value).toBe(source); await flow.submit();
    expect(create.mock.lastCall?.[0]).toEqual({ requestId: expect.any(String), scanType: 'LOCATION', scanCode: 'SOURCE-1', object: { containerType: 'VEHICLE', containerCode: 'CAR-1' }, version: 7, destinationLocationCode: 'DEST-2' });
  });
  it.each(['identity', 'source', 'quantity', 'batch'])('keeps scan context when a readonly detail is invalid: %s', async field => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const data = materials();
    if (field === 'identity') data.box.containerCode = 'OTHER';
    if (field === 'source') Object.assign(data, { sourceSystem: 'OTHER' });
    if (field === 'quantity') data.materials[0].quantity = data.totalQuantity = 2;
    if (field === 'batch') data.materials[0].materialBatch = '';
    vi.spyOn(api, 'getMaterials').mockResolvedValue(data); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); const before = flow.options.value;
    await flow.openMaterials('BOX-1'); expect(flow.options.value).toBe(before); expect(flow.detail.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
  });
  it.each([408, 503, undefined])('manually reuses the full request after an unknown %s result, preserving it through canceled or unchanged selection', async status => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockRejectedValue(status ? new ApiRequestError('结果未确认', status) : new Error('网络异常'));
    vi.spyOn(api, 'getMaterials').mockResolvedValue(materials()); const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); await flow.submit();
    expect(create).toHaveBeenCalledOnce(); flow.openChoice(); flow.closeChoice(); await flow.openMaterials('BOX-1'); flow.closeMaterials();
    flow.openChoice(); flow.choose(flow.destination.value!); await flow.submit(); expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
  it('明确拒绝后允许更换目标，超时后只允许原请求重试', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot());
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce(new ApiRequestError('明确拒绝', 400))
      .mockRejectedValueOnce(new Error('网络异常')).mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics();
    await flow.scan('SOURCE-1'); await flow.submit(); flow.openChoice(); flow.choose(flow.candidates.value[0]); await flow.submit();
    expect(create.mock.calls[1][0].requestId).not.toBe(create.mock.calls[0][0].requestId);
    expect(create.mock.calls[1][0].destinationLocationCode).toBe('DEST-1');
    flow.openChoice(); flow.choose(flow.candidates.value[1]); await flow.scan('CAR-2');
    expect(get).toHaveBeenCalledOnce(); await flow.submit();
    expect(create.mock.calls[2][0]).toEqual(create.mock.calls[1][0]); expect(flow.options.value).toBeNull();
  });
  it.each(['id', 'task identity', 'task version', 'container version', 'container identity', 'origin', 'target', 'vendor', 'type', 'status', 'time', 'trigger', 'pending'])('does not clear or rotate the UUID on an incomplete creation receipt: %s', async field => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockImplementation(async input => {
      const data = receipt(input);
      if (field === 'id') data.requestId = 'wrong';
      if (field === 'task identity') data.task.taskId = '1e19';
      if (field === 'task version') data.task.version = 0;
      if (field === 'container version') data.task.container.version = input.version - 1;
      if (field === 'container identity') data.task.container.containerCode = 'OTHER';
      if (field === 'origin') data.task.origin.locationName = '';
      if (field === 'target') data.task.destination.locationCode = 'OTHER';
      if (field === 'vendor') data.task.vendor = 'HIKVISION';
      if (field === 'type') Object.assign(data.task, { taskType: 'PROCESS_ROUTE' });
      if (field === 'status') Object.assign(data.task, { status: 'CREATED' });
      if (field === 'time') data.task.createdTime = '2026-10-12';
      if (field === 'trigger') data.task.triggerMode = '';
      if (field === 'pending') Object.assign(data, { resultType: 'PENDING' });
      return data;
    });
    const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); await flow.submit(); expect(flow.options.value).not.toBeNull(); expect(flow.notice.value?.error).toBe(true);
    await flow.submit(); expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
  it.each(['QUEUED', 'DISPATCHING', 'ACCEPTED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'] as const)('recognizes an already-created task in %s without implying physical arrival or repeating creation', async status => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create').mockImplementation(async input => ({ ...receipt(input), task: { ...receipt(input).task, status } }));
    const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1'); await flow.submit(); await flow.submit(); expect(create).toHaveBeenCalledOnce();
    expect(flow.options.value).toBeNull(); expect(flow.notice.value?.text).toContain('创建成功，任务编号：WH-1');
  });
  it('discards obsolete scan/detail/create responses and never restores or sends a hidden write', async () => {
    let resolve!: (data: WarehouseLogisticsOptions) => void; const get = vi.spyOn(api, 'getOptions').mockReturnValueOnce(new Promise(done => { resolve = done; }));
    let flow = useWarehouseLogistics(); const scan = flow.scan('SOURCE-1'); await flushPromises(); flow.dispose(); resolve(snapshot()); await scan; await flow.scan('SOURCE-1'); expect(get).toHaveBeenCalledOnce();
    flow = useWarehouseLogistics(); flow.resume(); get.mockResolvedValue(snapshot()); await flow.scan('SOURCE-1'); let resolveDetail!: (data: BoxMaterials) => void;
    vi.spyOn(api, 'getMaterials').mockReturnValueOnce(new Promise(done => { resolveDetail = done; })); const detail = flow.openMaterials('BOX-1');
    flow.dispose(); flow = useWarehouseLogistics(); flow.resume(); resolveDetail(materials()); await detail; expect(flow.detail.value).toBeNull();
    await flow.scan('SOURCE-1'); let resolveTask!: (data: TaskCreationResponse) => void; const create = vi.spyOn(api, 'create').mockReturnValueOnce(new Promise(done => { resolveTask = done; }));
    const submit = flow.submit(); flow.dispose(); flow = useWarehouseLogistics(); flow.resume(); resolveTask(receipt(create.mock.lastCall![0])); await submit;
    expect(flow.notice.value).toBeNull(); expect(flow.options.value).toBeNull(); await flow.submit(); expect(create).toHaveBeenCalledOnce();
  });
  it('从整车申请带入料车时只查询一次，核对推荐目标并确认后才创建任务', async () => {
    const data = snapshot(); data.object.containerCode = '车/A&01';
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(data);
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const page = mount(WarehousePage, { global: { stubs: { picker: true, 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.load.forEach(load => load({ vehicleCode: data.object.containerCode }));
      hooks.show.forEach(show => show()); await flushPromises();
      expect(get).toHaveBeenCalledWith(data.object.containerCode);
      expect(page.get('.object-card').text()).toContain(data.object.containerCode);
      expect(page.get('.destination-card').text()).toContain('库房接驳位2');
      hooks.hide.forEach(hide => hide()); hooks.show.forEach(show => show()); await flushPromises();
      expect(get).toHaveBeenCalledOnce(); expect(create).not.toHaveBeenCalled();
      await page.get('.footer .primary').trigger('tap'); await flushPromises();
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ scanType: 'VEHICLE', scanCode: data.object.containerCode, version: 7, destinationLocationCode: 'DEST-2' }));
      expect(page.get('[role="status"].notice').text()).toContain('任务编号：WH-1');
    } finally { page.unmount(); }
  });
  it('带入料车查询若仅匹配到了起始位置则提示失败，可重新扫码', async () => {
    vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); const create = vi.spyOn(api, 'create');
    const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1', true);
    expect(flow.notice.value?.text).toContain('料车与本次缴库申请不一致'); expect(flow.canSubmit.value).toBe(false);
    await flow.scan('SOURCE-1'); expect(flow.canSubmit.value).toBe(true); expect(create).not.toHaveBeenCalled();
  });
  it('renders content and optional batches, blocks modal background clear and hidden scanner events', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot()); vi.spyOn(api, 'getMaterials').mockResolvedValue(materials());
    const wrapper = mount(WarehousePage, { global: { stubs: { picker: true, 'scroll-view': { template: '<div><slot /></div>' } } } });
    hooks.show.forEach(fn => fn()); wrapper.findComponent(ScanInput).vm.$emit('scan', 'SOURCE-1'); await flushPromises(); expect(wrapper.text()).toContain('实际内容未确认');
    await wrapper.get('.box-row').trigger('tap'); await flushPromises(); expect(wrapper.get('.detail-modal').text()).toContain('批次 000019');
    await wrapper.get('.footer button').trigger('tap'); expect(wrapper.find('.detail-modal').exists()).toBe(true); await wrapper.get('.detail-footer button').trigger('tap');
    await wrapper.get('.choice').trigger('tap'); await wrapper.get('.footer button').trigger('tap'); expect(wrapper.find('.cascade-modal').exists()).toBe(true);
    hooks.hide.forEach(fn => fn()); await flushPromises(); wrapper.findComponent(ScanInput).vm.$emit('scan', 'SOURCE-1'); await flushPromises(); expect(get).toHaveBeenCalledOnce();
    expect(wrapper.find('.choice').exists()).toBe(true); hooks.show.forEach(fn => fn()); await flushPromises();
    expect(wrapper.find('.cascade-modal').exists()).toBe(true);
    await wrapper.get('.cascade-modal .actions button').trigger('tap');
    wrapper.findComponent(ScanInput).vm.$emit('scan', 'SOURCE-1'); await flushPromises();
    expect(get.mock.calls).toEqual([['SOURCE-1'], ['SOURCE-1']]);
    expect(wrapper.find('.dialog').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('缴库发起按起点和载具刷新候选', () => {
  it('手扫已绑定料车直接查目标和关联箱，确认后按车提交', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValue(snapshot());
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics();
    await flow.scan(' CAR-1 ');
    expect(get.mock.calls).toEqual([['CAR-1']]);
    expect(flow.origin.value?.locationCode).toBe('SOURCE-1');
    expect(flow.loadDetails.value?.boxes).toHaveLength(2);
    expect(flow.destination.value?.locationCode).toBe('DEST-2');
    expect(create).not.toHaveBeenCalled();
    await flow.submit();
    expect(create.mock.calls[0][0]).toMatchObject({ scanType: 'VEHICLE', scanCode: 'CAR-1', version: 7 });
    expect(flow.vehicle.value).toBeNull();
  });

  it.each([false, true])('未绑定料车先显示车号，补扫库位取完整快照和箱明细，申请跳转=%s', async fromApplication => {
    const get = vi.spyOn(api, 'getOptions').mockRejectedValueOnce(new ApiRequestError('未绑定起点', 400))
      .mockResolvedValueOnce(refreshed());
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics();
    await flow.scan('CAR-2', fromApplication);
    expect(flow.vehicle.value?.containerCode).toBe('CAR-2');
    expect(flow.hint.value).toBe('请补扫起始库位');
    expect(flow.origin.value).toBeNull();
    expect(flow.loadDetails.value).toBeNull();
    expect(flow.canSubmit.value).toBe(false);
    await flow.scan('SOURCE-1');
    expect(get.mock.calls).toEqual([['CAR-2'], ['SOURCE-1', 'CAR-2']]);
    expect(flow.loadDetails.value?.boxes[0].boxCode).toBe('BOX-NEW');
    expect(create).not.toHaveBeenCalled();
    await flow.submit();
    expect(create.mock.calls[0][0]).toMatchObject({ scanType: 'LOCATION', scanCode: 'SOURCE-1',
      version: 8, bindingSnapshot: refreshed().bindingSnapshot, destinationLocationCode: 'DEST-2' });
  });

  it('更换库位保留实扫料车，取消不改变明细，确认后只按最新库位及快照提交', async () => {
    const first = { ...snapshot(), origin: { locationCode: 'SOURCE-2', locationName: '原始位' } };
    const next = refreshed('CAR-1', 10, 'BOX-10');
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(first).mockResolvedValue(next);
    const create = vi.spyOn(api, 'create').mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics();
    await flow.scan('CAR-1');
    await flow.scan('SOURCE-1');
    expect(flow.replacement.value?.changingSite).toBe(true);
    await flow.submit();
    expect(create).not.toHaveBeenCalled();
    flow.cancelReplacement();
    expect(flow.options.value).toBe(first);
    await flow.scan('SOURCE-1');
    flow.confirmReplacement();
    expect(flow.loadDetails.value?.boxes[0].boxCode).toBe('BOX-10');
    await flow.scan('SOURCE-1');
    expect(get.mock.calls).toEqual([['CAR-1'], ...Array(3).fill(['SOURCE-1', 'CAR-1'])]);
    await flow.submit();
    expect(create.mock.calls[0][0]).toMatchObject({ scanCode: 'SOURCE-1', scanType: 'LOCATION', version: 10,
      object: { containerCode: 'CAR-1' }, bindingSnapshot: next.bindingSnapshot });
  });

  it('库位自动带出的车不随换位保留，切换空位清除车和箱，原目标失效后需重选', async () => {
    const preview = empty();
    preview.origin.locationCode = 'SOURCE-2';
    preview.destinations = preview.destinations.slice(0, 1);
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(preview);
    const flow = useWarehouseLogistics();
    await flow.scan('SOURCE-1'); await flow.scan('SOURCE-2');
    expect(get.mock.calls).toEqual([['SOURCE-1'], ['SOURCE-2']]);
    expect(flow.replacement.value?.vehicle).toBeNull();
    flow.confirmReplacement();
    expect(flow.origin.value?.locationCode).toBe('SOURCE-2');
    expect(flow.vehicle.value).toBeNull();
    expect(flow.loadDetails.value).toBeNull();
    expect(flow.destination.value).toBeNull();
    expect(flow.canSubmit.value).toBe(false);
    expect(flow.notice.value?.text).toContain('原目标地点已不可用');
  });

  it('首扫超时不猜测车位关系，二次扫码识别失败保留原信息', async () => {
    vi.spyOn(api, 'getOptions').mockRejectedValueOnce(new ApiRequestError('超时', 408)).mockResolvedValue(snapshot());
    const flow = useWarehouseLogistics();
    await flow.scan('CAR-1');
    expect(locations.getContainer).not.toHaveBeenCalled();
    await flow.scan('SOURCE-1');
    const before = flow.options.value;
    vi.mocked(locations.getContainer).mockRejectedValueOnce(new ApiRequestError('无法唯一识别', 400));
    await flow.scan('OTHER');
    expect(flow.notice.value?.text).toBe('无法唯一识别');
    expect(flow.options.value).toBe(before);
  });

  it('先预选，补扫和同车重扫后采用最新目标、关联箱、版本及快照，重复提交受保护', async () => {
    const latest = refreshed('CAR-2', 19, 'BOX-19');
    latest.destinations[0].location.locationName = '目标新名称';
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(empty()).mockResolvedValueOnce(refreshed()).mockResolvedValueOnce(latest);
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce(new ApiRequestError('超时', 503)).mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics();
    await flow.scan('SOURCE-1');
    expect(flow.vehicle.value).toBeNull(); expect(flow.candidates.value).toHaveLength(2);
    expect(flow.destination.value).toBeNull(); flow.openChoice(); flow.choose(flow.candidates.value[0]);
    await flow.submit(); expect(create).not.toHaveBeenCalled();
    await flow.scan(' CAR-2 '); expect(flow.loadDetails.value?.boxes[0].boxCode).toBe('BOX-NEW');
    await flow.scan('CAR-2');
    expect(get.mock.calls).toEqual([['SOURCE-1'], ['SOURCE-1', 'CAR-2'], ['SOURCE-1', 'CAR-2']]);
    expect(flow.destination.value?.locationName).toBe('目标新名称');
    expect(flow.loadDetails.value?.boxes[0].boxCode).toBe('BOX-19');
    expect(flow.canSubmit.value).toBe(true); expect(create).not.toHaveBeenCalled();
    await flow.submit(); await flow.submit();
    expect(create.mock.calls[0][0]).toEqual({ requestId: expect.any(String), scanType: 'LOCATION', scanCode: 'SOURCE-1',
      object: { containerType: 'VEHICLE', containerCode: 'CAR-2' }, version: 19, destinationLocationCode: 'DEST-1', bindingSnapshot: latest.bindingSnapshot });
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]); expect(flow.options.value).toBeNull();
  });

  it('无推荐可手选，原地点失效即使有其他推荐也不自动改派，唯一候选仍可手动选择', async () => {
    const next = refreshed();
    next.destinations = next.destinations.slice(1);
    vi.spyOn(api, 'getOptions').mockResolvedValueOnce(empty()).mockResolvedValueOnce(next);
    const create = vi.spyOn(api, 'create');
    const page = mount(WarehousePage, { global: { stubs: { picker: true, 'scroll-view': { template: '<div><slot /></div>' } } } });
    try {
      hooks.show.forEach(show => show());
      const scan = async (code: string) => { page.getComponent(ScanInput).vm.$emit('scan', code); await flushPromises(); };
      await scan('SOURCE-1');
      expect(page.get('.choice').text()).toContain('请选择目标地点');
      await page.get('.choice').trigger('tap');
      page.getComponent({ name: 'LocationCascade' }).vm.$emit('confirm', empty().destinations[0].location);
      await flushPromises(); expect(page.get('.choice').text()).toContain('库房接驳位1');
      expect(page.get('.footer .primary').attributes('disabled')).toBeDefined();
      await scan('CAR-2');
      expect(page.get('.choice').text()).toContain('请选择目标地点');
      expect(page.text()).toContain('原目标地点已不可用');
      expect(page.get('.box-row').text()).toContain('BOX-NEW');
      expect(page.get('.footer .primary').attributes('disabled')).toBeDefined();
      await page.get('.choice').trigger('tap');
      page.getComponent({ name: 'LocationCascade' }).vm.$emit('confirm', next.destinations[0].location);
      await flushPromises();
      expect(page.get('.single-destination').text()).toContain('库房接驳位2');
      expect(page.get('.footer .primary').attributes('disabled')).toBeUndefined(); expect(create).not.toHaveBeenCalled();
    } finally { page.unmount(); }
  });

  it('重扫失败、车号或起点不符、快照无效、箱数异常时不串用旧数据，空车清除原明细', async () => {
    const valid = refreshed();
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(new Error('查询失败'))
      .mockResolvedValueOnce({ ...valid, origin: { ...valid.origin, locationCode: 'OTHER' } })
      .mockResolvedValueOnce(refreshed('CAR-3')).mockResolvedValueOnce({ ...valid, bindingSnapshot: undefined })
      .mockResolvedValueOnce({ ...valid, bindingSnapshot: 'X'.repeat(65) })
      .mockResolvedValueOnce({ ...valid, totalMaterialQuantity: 999 })
      .mockResolvedValueOnce({ ...valid, eligibility: { allowed: false, reason: '未缴库' } })
      .mockResolvedValueOnce({ ...valid, boxes: [], totalMaterialQuantity: 0 });
    const flow = useWarehouseLogistics(); await flow.scan('SOURCE-1');
    const previous = flow.options.value;
    for (let i = 0; i < 7; i++) {
      await flow.scan('CAR-2');
      expect(flow.options.value).toBe(previous); expect(flow.notice.value?.error).toBe(true);
      expect(flow.loadDetails.value?.boxes[0].boxCode).toBe('BOX-1');
    }
    await flow.scan('CAR-2'); expect(get).toHaveBeenCalledTimes(9);
    expect(flow.replacement.value?.vehicle?.containerCode).toBe('CAR-2');
    flow.confirmReplacement();
    expect(flow.loadDetails.value?.boxes).toEqual([]); expect(flow.vehicle.value?.containerCode).toBe('CAR-2');
  });

  it('申请跳转后扫另一辆车按原库位查询并提交，409 后手动刷新重选', async () => {
    const get = vi.spyOn(api, 'getOptions').mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(refreshed()).mockResolvedValueOnce(refreshed('CAR-2', 10));
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce(new ApiRequestError('目标已占用', 409)).mockImplementation(async input => receipt(input));
    const flow = useWarehouseLogistics(); await flow.scan('CAR-1', true); await flow.scan('CAR-2');
    expect(flow.canSubmit.value).toBe(false);
    flow.confirmReplacement();
    expect(flow.scanType.value).toBe('LOCATION'); expect(flow.scanCode.value).toBe('SOURCE-1');
    await flow.submit(); await flow.submit(); expect(create).toHaveBeenCalledOnce();
    expect(flow.needsRefresh.value).toBe(true); expect(flow.destination.value).toBeNull();
    await flow.refresh(); expect(flow.destination.value).toBeNull(); expect(flow.canSubmit.value).toBe(false);
    expect(get.mock.calls).toEqual([['CAR-1'], ['SOURCE-1', 'CAR-2'], ['SOURCE-1', 'CAR-2']]);
    flow.openChoice(); flow.choose(flow.candidates.value[0]); await flow.submit();
    expect(create.mock.calls[1][0]).toMatchObject({ scanType: 'LOCATION', scanCode: 'SOURCE-1', version: 10,
      bindingSnapshot: refreshed('CAR-2', 10).bindingSnapshot, destinationLocationCode: 'DEST-1' });
    expect(create.mock.calls[1][0].requestId).not.toBe(create.mock.calls[0][0].requestId);
  });

  it('空位预览遵循待补扫标记，同一辆车重查明确不可发起后禁止使用旧资格', async () => {
    const preview = empty();
    const latest = refreshed();
    vi.spyOn(api, 'getOptions').mockResolvedValueOnce({ ...preview, origin: { ...preview.origin, locationType: 'DOCK_POSITION' } })
      .mockResolvedValueOnce(latest).mockResolvedValueOnce({ ...latest, eligibility: { allowed: false, reason: '已有未结束的任务' } });
    const create = vi.spyOn(api, 'create');
    const flow = useWarehouseLogistics();
    await flow.scan('SOURCE-1');
    expect(flow.candidates.value).toHaveLength(2);
    expect(flow.canSubmit.value).toBe(false);
    await flow.scan('CAR-2');
    expect(flow.canSubmit.value).toBe(true);
    await flow.scan('CAR-2');
    expect(flow.notice.value?.text).toBe('已有未结束的任务');
    expect(flow.canSubmit.value).toBe(false);
    expect(flow.needsRefresh.value).toBe(true);
    await flow.submit();
    expect(create).not.toHaveBeenCalled();
  });

  it('拒绝互相矛盾的待补扫标记、箱清单和数量', async () => {
    const flow = useWarehouseLogistics(); const get = vi.spyOn(api, 'getOptions');
    for (const value of [{ ...empty(), boxes: snapshot().boxes, totalMaterialQuantity: 4 },
      { ...empty(), requiresVehicleScan: false }, { ...snapshot(), requiresVehicleScan: true },
      { ...empty(), totalMaterialQuantity: 1 }]) {
      get.mockResolvedValueOnce(value); await flow.scan('SOURCE-1');
      expect(flow.options.value).toBeNull(); expect(flow.canSubmit.value).toBe(false);
    }
  });

  it('重查期间禁止提交，清空后忽略迟到的车、箱和目标', async () => {
    let resolve!: (value: WarehouseLogisticsOptions) => void;
    vi.spyOn(api, 'getOptions').mockResolvedValueOnce(snapshot()).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const create = vi.spyOn(api, 'create'); const flow = useWarehouseLogistics();
    await flow.scan('SOURCE-1'); const scan = flow.scan('CAR-2');
    await flow.submit(); expect(create).not.toHaveBeenCalled();
    flow.clear(); resolve(refreshed()); await scan;
    expect(flow.origin.value).toBeNull(); expect(flow.loadDetails.value).toBeNull(); expect(flow.candidates.value).toEqual([]);
  });
});
