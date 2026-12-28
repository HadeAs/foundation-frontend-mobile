import { testRequest } from './helpers/testRequest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import LocationCascade from '../../components/LocationCascade.vue';
import { resetMockData } from './fixtures/nariBackend';
import * as mock from './fixtures/nariBackend';
import { seedTestSession } from './helpers/authSession';
import { logisticsApi as api, type SiteLogisticsOptions } from '../logistics';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';
import { shippingApi, shippingRequest } from '../shipping';
import { locationBindingApi } from '../locationBinding';

const storage = new Map<string, unknown>();
const network = vi.fn(testRequest);
async function finish<T>(promise: Promise<T>): Promise<T> { await vi.runAllTimersAsync(); return promise; }
beforeEach(async () => {
  vi.useFakeTimers(); storage.clear(); network.mockClear(); resetMockData();
  vi.stubGlobal('uni', { request: network, getStorageSync: (key: string) => storage.get(key) || '',
    setStorageSync: (key: string, value: unknown) => storage.set(key, value), removeStorageSync: (key: string) => storage.delete(key) });
  seedTestSession();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('logistics creation', () => {
  it('preserves eligibility reasons up to 500 characters without relaxing code limits', async () => {
    const valid = await finish(api.getOptions('KW-LOG-NORMAL'));
    const get = vi.spyOn(api, 'getOptions');
    const flow = useLogisticsCreation();
    for (const length of [1, 128, 129, 200, 500]) {
      const reason = '错'.repeat(length);
      flow.clear();
      get.mockResolvedValueOnce({ ...valid, eligibility: { allowed: false, reason } });
      await flow.scan('KW-LOG-NORMAL');
      expect(flow.notice.value).toEqual({ text: reason, error: true });
      expect(flow.options.value).not.toBeNull();
      expect(flow.candidates.value).toHaveLength(0);
    }
    for (const reason of ['', '   ', '错'.repeat(501), undefined]) {
      flow.clear();
      get.mockResolvedValueOnce({ ...valid, eligibility: { allowed: false, reason } });
      await flow.scan('KW-LOG-NORMAL');
      expect(flow.notice.value?.text).toContain('物流任务信息不完整');
      expect(flow.options.value).toBeNull();
    }
    get.mockClear(); await flow.scan('X'.repeat(129)); expect(get).not.toHaveBeenCalled();
  });
  it.each(['KW-LOG-EMPTY', 'KW-LOG-NORMAL'])('uses the refreshed vehicle and snapshot for %s through the request adapter', async site => {
    const flow = useLogisticsCreation();
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.scan(site));
    if (!flow.vehicle.value) await flow.submit(flow.visible.value[0]);
    await finish(flow.scan('CAR-LOG-SINGLE'));
    if (flow.replacement.value) flow.confirmReplacement();
    expect(transport.mock.calls.map(([call]) => call.data)).toEqual([{ scanCode: site }, { scanCode: 'CAR-LOG-SINGLE' }, { scanCode: site, vehicleCode: 'CAR-LOG-SINGLE' }]);
    const snapshot = flow.options.value?.bindingSnapshot;
    expect(snapshot).toHaveLength(64);
    await finish(flow.submit(flow.visible.value[0]));
    expect(transport.mock.lastCall?.[0].data).toMatchObject({ originLocationCode: site, bindingSnapshot: snapshot,
      object: { containerType: 'VEHICLE', containerCode: 'CAR-LOG-SINGLE' } });
    expect(flow.notice.value?.text).toBe('运输任务已创建');
    expect(flow.site.value).toBe('');
  });

  it('未绑定料车首扫按台账核实，库位补扫查询最新组合，点选才提交且不写位置接口', async () => {
    const flow = useLogisticsCreation();
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.scan('CAR-EMPTY'));
    expect(flow.vehicle.value?.containerCode).toBe('CAR-EMPTY');
    expect(flow.site.value).toBe('');
    expect(flow.candidates.value).toEqual([]);
    await finish(flow.scan('KW-LOG-EMPTY'));
    expect(flow.options.value?.bindingSnapshot).toHaveLength(64);
    expect(transport.mock.calls.every(([call]) => call.method === 'GET')).toBe(true);
    expect(transport.mock.lastCall?.[0].data).toEqual({ scanCode: 'KW-LOG-EMPTY', vehicleCode: 'CAR-EMPTY' });
    await finish(flow.submit(flow.visible.value[0]));
    expect(transport.mock.calls.filter(([call]) => call.method === 'POST').map(([call]) => call.url.split('/').pop())).toEqual(['tasks']);
    expect(flow.notice.value?.text).toBe('运输任务已创建');
  });

  it('does not auto-submit a single recommendation and lets the user search all 225 destinations', async () => {
    const flow = useLogisticsCreation();
    const transport = vi.spyOn(mock, 'resolveMockRequest');
    await finish(flow.scan(' KW-LOG-SINGLE '));
    expect(transport.mock.lastCall?.[0].data).toEqual({ scanCode: 'KW-LOG-SINGLE' });
    expect(flow.visible.value).toHaveLength(1);
    expect(transport).toHaveBeenCalledOnce();
    flow.clear();
    await finish(flow.scan('KW-LOG-LONG'));
    expect(flow.vehicle.value?.containerCode).toBe('CAR-LOG-LONG');
    expect(flow.candidates.value).toHaveLength(225);
    expect(flow.expandedFloor.value).toBe('F1');
    flow.filter('缓存区');
    expect(flow.visible.value.every(t => t.storageName === '缓存区')).toBe(true);
    expect(flow.floors.value.map(floor => floor.code)).toEqual(['F1', 'F2']);
    expect(flow.expandedFloor.value).toBe('F1');
    flow.toggleFloor('F2');
    expect(flow.expandedFloor.value).toBe('F2');
    await flow.submit(flow.floors.value[0].storages[0].items[0]);
    expect(transport).toHaveBeenCalledTimes(2);
    flow.filter('无匹配地标');
    expect(flow.expandedFloor.value).toBeNull();
    flow.filter(' dest-225 ');
    expect(flow.expandedFloor.value).toBe('F2');
    expect(flow.visible.value.map(t => t.locationCode)).toEqual(['DEST-225']);
    await flow.submit(flow.candidates.value[0]);
    flow.toggleFloor('F2');
    expect(flow.expandedFloor.value).toBeNull();
    await flow.submit(flow.visible.value[0]);
    expect(transport).toHaveBeenCalledTimes(2);
    flow.toggleFloor('F2');
    await finish(flow.submit(flow.visible.value[0]));
    expect(transport.mock.lastCall?.[0].data).toMatchObject({ destinationLocationCode: 'DEST-225' });
    expect(flow.search.value).toBe('');
    expect(flow.expandedFloor.value).toBeNull();
  });
  it('replays backend vendor/type and version, submits once and clears after success', async () => {
    for (const [code, vendor, taskType] of [['KW-LOG-HIK', 'HIKVISION', 'GENERAL'], ['KW-LOG-PROCESS', 'STANDARD', 'GENERAL']]) {
      const flow = useLogisticsCreation();
      await finish(flow.scan(code));
      const target = flow.candidates.value[0];
      const create = vi.spyOn(api, 'create');
      await finish(Promise.all([flow.submit(target), flow.submit(target)]));
      expect(create).toHaveBeenCalledOnce();
      expect(create.mock.calls[0][0]).toEqual({ requestId: expect.any(String), object: { containerType: 'VEHICLE', containerCode: code.replace('KW-', 'CAR-') }, version: 1,
        vendor, taskType, destinationMode: 'SPECIFIED', originLocationCode: code, destinationLocationCode: 'DEST-001' });
      expect(flow.notice.value?.text).toBe('运输任务已创建');
      expect(flow.options.value).toBeNull();
      expect(flow.site.value).toBe(''); expect(flow.vehicle.value).toBeNull();
      create.mockRestore();
      await finish(flow.scan(code));
      expect(flow.candidates.value).toHaveLength(0);
      expect(flow.notice.value?.text).toContain('未结束物流任务');
    }
  });
  it('keeps the source on explicit failure and uses a new UUID on a fresh tap without reloading destinations', async () => {
    const flow = useLogisticsCreation();
    await finish(flow.scan('KW-LOG-FAIL'));
    const create = vi.spyOn(api, 'create');
    await finish(flow.submit(flow.candidates.value[0]));
    expect(flow.notice.value?.text).toBe('物流任务创建失败：目标位置暂不可用');
    expect(flow.vehicle.value?.containerCode).toBe('CAR-LOG-FAIL');
    expect(flow.candidates.value.length).toBeGreaterThan(0);
    expect(create).toHaveBeenCalledOnce();
    await finish(flow.submit(flow.candidates.value[0]));
    expect(create.mock.calls[0][0].requestId).not.toBe(create.mock.calls[1][0].requestId);
  });
  it('disables ineligible/empty results, rejects bad scans or incomplete hierarchy, and ignores late responses', async () => {
    const flow = useLogisticsCreation();
    for (const code of ['KW-LOG-NO-END', 'KW-LOG-BLOCKED']) {
      flow.clear(); await finish(flow.scan(code));
      expect(flow.candidates.value).toHaveLength(0);
    }
    for (const code of ['UNKNOWN', 'CONTAINER-AMBIGUOUS', 'KW-SHIP-BOX', 'KW-BOUND-CAR']) {
      flow.clear(); await finish(flow.scan(code)); expect(flow.options.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
    }
    const valid = await finish(api.getOptions('KW-LOG-NORMAL'));
    vi.spyOn(api, 'getOptions').mockResolvedValueOnce({ ...valid, destinations: [{ ...valid.destinations[0], location: { ...valid.destinations[0].location, areaName: '' } }] });
    await flow.scan('KW-LOG-NORMAL'); expect(flow.options.value).toBeNull();
    let resolve!: (value: SiteLogisticsOptions) => void;
    vi.spyOn(api, 'getOptions').mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const stale = flow.scan('KW-LOG-NORMAL'); flow.clear(); resolve(valid); await stale;
    expect(flow.options.value).toBeNull();
    const get = vi.spyOn(api, 'getOptions'); get.mockClear();
    await flow.scan(' '); await flow.scan('X'.repeat(129)); expect(get).not.toHaveBeenCalled();
  });
  it('carries shippingNo only for the handed-off vehicle; logistics failure/cancel never rolls shipping back', async () => {
    const shipped = await finish(shippingApi.submit(shippingRequest(await finish(shippingApi.getObject('CAR-SHIP')))));
    const flow = useLogisticsCreation();
    flow.setShipment(shipped.object.containerCode, shipped.shippingNo);
    await finish(flow.scan('KW-SHIP-CAR'));
    expect(flow.options.value?.object?.version).toBe(shipped.object.version);
    const create = vi.spyOn(api, 'create').mockRejectedValueOnce(new Error('创建失败'));
    await flow.submit(flow.candidates.value[0]); expect(flow.options.value).not.toBeNull();
    expect((await finish(shippingApi.getObject('CAR-SHIP'))).totalMaterialQuantity).toBe(0);
    await finish(flow.retry()); expect(create.mock.lastCall?.[0].shippingNo).toBe(shipped.shippingNo);
    await finish(flow.scan('KW-LOG-NORMAL'));
    await finish(flow.submit(flow.candidates.value[0])); expect(create.mock.lastCall?.[0].shippingNo).toBeUndefined();
  });
  it('revalidates source and candidates server-side and protects idempotent submissions', async () => {
    const flow = useLogisticsCreation(); await finish(flow.scan('KW-LOG-NORMAL'));
    const create = vi.spyOn(api, 'create'); await finish(flow.submit(flow.candidates.value[0]));
    const input = create.mock.calls[0][0]; const first = await create.mock.results[0].value;
    expect(await finish(api.create(input))).toEqual(first);
    const bad = expect(api.create({ ...input, destinationLocationCode: 'WRONG' })).rejects.toThrow('相同请求标识'); await finish(bad);
    await finish(flow.scan('KW-LOG-SINGLE'));
    const location = await finish(locationBindingApi.getLocation('KW-LOG-SINGLE'));
    await finish(locationBindingApi.unbind({ locationCode: 'KW-LOG-SINGLE', version: location.version, container: { containerType: 'VEHICLE', containerCode: 'CAR-LOG-SINGLE' }, containerVersion: location.container!.version }));
    await finish(flow.submit(flow.candidates.value[0])); expect(flow.notice.value?.error).toBe(true); expect(flow.options.value).not.toBeNull();
  });
  it('cascades by codes, clears descendants, cancels without committing, and confirms only complete paths', async () => {
    const options = await finish(api.getOptions('KW-LOG-NORMAL'));
    const wrapper = mount(LocationCascade, { props: { byStorage: true, locations: options.destinations.map((item) => item.location) }, global: { stubs: {
      picker: { name: 'TestPicker', props: ['range', 'value', 'disabled'], template: '<div><slot /></div>' }
    } } });
    const pickers = wrapper.findAllComponents({ name: 'TestPicker' });
    const change = async (i: number, value: number) => { pickers[i].vm.$emit('change', { detail: { value } }); await wrapper.vm.$nextTick(); };
    expect(pickers.map((picker) => picker.props('value'))).toEqual([0, 0, 0]);
    expect(pickers[1].props('disabled')).toBe(true);
    await change(0, 1); await change(1, 1); await change(2, 1);
    expect(wrapper.find('button.primary').attributes('disabled')).toBeUndefined();
    await change(1, 2); expect(pickers[2].props('value')).toBe(0);
    await change(2, 1); await change(0, 2);
    expect(pickers.map((picker) => picker.props('value'))).toEqual([2, 0, 0]);
    expect(wrapper.find('button.primary').attributes('disabled')).toBeDefined();
    await wrapper.find('button').trigger('tap'); expect(wrapper.emitted('cancel')).toHaveLength(1); expect(wrapper.emitted('confirm')).toBeUndefined();
    await change(1, 1); await change(2, 1); await wrapper.find('button.primary').trigger('tap');
    expect(wrapper.emitted('confirm')?.[0]?.[0]).toMatchObject({ floorCode: 'F2', storageCode: 'S1', locationCode: 'DEST-005' });
    wrapper.unmount();
  });
});
