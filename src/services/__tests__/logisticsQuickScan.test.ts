import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';
import { locationBindingApi as locations } from '../locationBinding';
import { logisticsApi as api, type LogisticsOptions } from '../logistics';
import { ApiRequestError } from '../nariRequest';

const eligibility = { allowed: true };
const car = (code: string, version: number) => ({ containerCode: code, containerType: 'VEHICLE' as const, version });
const site = (code: string) => ({ locationCode: code, locationName: '起点' });
const original = (): LogisticsOptions => ({
  requiresVehicleScan: false, object: car('C1', 5), origin: site('S1'), vendor: 'STANDARD', taskType: 'GENERAL', eligibility,
  returnLineSideEligibility: { allowed: false, reason: '不适用' },
  destinations: ['D1', 'D2'].map(code => ({ recommended: code === 'D1', location: {
    locationCode: code, locationName: '目标' + code, floorCode: 'F1', floorName: '一楼', areaCode: 'A', areaName: '接驳区', storageCode: 'ZONE-' + code, storageName: '功能区' + code
  } }))
});

beforeEach(() => {
  vi.spyOn(api, 'getOptions').mockImplementation(async (_, code) => code ? {
    ...original(), object: car(code, 27), bindingSnapshot: 'X'.repeat(64) } : original());
  vi.spyOn(locations, 'getLocation');
  vi.spyOn(locations, 'getContainer').mockImplementation(async code => ({ container: car(code, 27), eligibility }));
  vi.spyOn(locations, 'bind');
  vi.spyOn(locations, 'rebind');
  vi.spyOn(locations, 'unbind');
  vi.spyOn(api, 'create').mockImplementation(async input => ({
    requestId: input.requestId,
    task: { taskNo: 'WL1', taskId: '123', version: 1, vendor: input.vendor, taskType: 'GENERAL',
      container: { ...input.object, version: input.version + 1 }, origin: site(input.originLocationCode),
      destination: { ...site(input.destinationLocationCode), locationName: '目标' },
      status: 'QUEUED', statusName: '排队中', triggerMode: 'MANUAL', createdTime: new Date().toISOString() }
  }));
});
afterEach(() => {
  expect(locations.getLocation).not.toHaveBeenCalled();
  expect(locations.bind).not.toHaveBeenCalled();
  expect(locations.rebind).not.toHaveBeenCalled();
  expect(locations.unbind).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('库位或料车首扫，补扫和重扫只读刷新目标和关系快照', () => {
  it('同一物理区域按功能区分组，按功能区名称或编码筛选目标', async () => {
    const flow = useLogisticsCreation(); await flow.scan('S1');
    expect(flow.floors.value[0].count).toBe(2);
    expect(flow.floors.value[0].storages.map(group => group.code)).toEqual(['ZONE-D1', 'ZONE-D2']);
    flow.filter('功能区D1');
    expect(flow.visible.value.map(item => item.locationCode)).toEqual(['D1']);
    flow.filter(' zone-d2 ');
    expect(flow.visible.value.map(item => item.locationCode)).toEqual(['D2']);
    expect(api.getOptions).toHaveBeenCalledOnce();
  });

  it('缺少功能区或同楼层功能区编码对应多个名称时不展示目标', async () => {
    for (const storageCode of ['', 'ZONE-D1']) {
      const data = original();
      data.destinations[1].location.storageCode = storageCode;
      vi.mocked(api.getOptions).mockResolvedValueOnce(data);
      const flow = useLogisticsCreation(); await flow.scan('S1');
      expect(flow.visible.value).toEqual([]);
      expect(flow.notice.value?.text).toContain('层级');
    }
  });

  it('已绑定料车可首扫，直接带出起点和目标，点选后按该料车版本发单', async () => {
    const flow = useLogisticsCreation();
    flow.setShipment('C1', 'SHIP1');
    await flow.scan(' C1 ');
    expect(flow.site.value).toBe('S1');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.candidates.value).toHaveLength(2);
    expect(locations.getContainer).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.visible.value[0]);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ originLocationCode: 'S1', version: 5, shippingNo: 'SHIP1' }));
  });

  it('未绑定料车先展示，补扫库位按新组合查询，重扫同库位刷新版本和目标', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('未绑定起点', 400));
    await flow.scan('C2');
    expect(flow.vehicle.value?.containerCode).toBe('C2');
    expect(flow.hint.value).toBe('请补扫起始库位');
    expect(flow.candidates.value).toEqual([]);
    vi.mocked(locations.getContainer).mockRejectedValueOnce(new ApiRequestError('非容器', 404));
    await flow.scan('S1');
    const old = flow.visible.value[0];
    const updated = original();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...updated, object: car('C2', 51),
      destinations: updated.destinations.slice(1), bindingSnapshot: 'N'.repeat(64) });
    await flow.scan('S1');
    expect(vi.mocked(api.getOptions).mock.calls).toEqual([['C2'], ['S1', 'C2'], ['S1', 'C2']]);
    expect(flow.candidates.value.map(t => t.locationCode)).toEqual(['D2']);
    await flow.submit(old);
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.visible.value[0]);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ originLocationCode: 'S1', version: 51,
      destinationLocationCode: 'D2', bindingSnapshot: 'N'.repeat(64), object: { containerType: 'VEHICLE', containerCode: 'C2' } }));
  });

  it('先扫车再换库位保留实扫车。取消不替换，确认后切换候选和快照', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('C1');
    const old = flow.candidates.value;
    const next = { ...original(), origin: site('S2'), bindingSnapshot: 'B'.repeat(64), destinations: original().destinations.slice(1) };
    vi.mocked(locations.getContainer).mockRejectedValue(new ApiRequestError('无此容器', 404));
    vi.mocked(api.getOptions).mockResolvedValue(next);
    await flow.scan('S2');
    expect(flow.replacement.value?.site).toBe('S2');
    expect(flow.site.value).toBe('S1');
    await flow.submit(old[0]); flow.cancelReplacement();
    expect(flow.candidates.value).toBe(old);
    await flow.scan('S2'); flow.confirmReplacement();
    expect(api.getOptions).toHaveBeenLastCalledWith('S2', 'C1');
    expect(flow.site.value).toBe('S2');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.visible.value.map(t => t.locationCode)).toEqual(['D2']);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('重扫库位时按新起点重新带出关联车，不把自动带出的车带往新起点', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    vi.mocked(locations.getContainer).mockRejectedValueOnce(new ApiRequestError('无此容器', 404));
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), origin: site('S2'), object: car('C3', 7) });
    await flow.scan('S2'); flow.confirmReplacement();
    expect(api.getOptions).toHaveBeenLastCalledWith('S2');
    expect(flow.vehicle.value?.containerCode).toBe('C3');
    expect(flow.site.value).toBe('S2');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('容器类型不明或识别超时不改起点，不继续查询，清空后忽略迟到识别结果', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    vi.mocked(locations.getContainer).mockRejectedValueOnce(new ApiRequestError('容器重码', 400))
      .mockRejectedValueOnce(new Error('断网'));
    await flow.scan('X'); expect(flow.notice.value?.text).toBe('容器重码');
    await flow.scan('X'); expect(flow.notice.value?.text).toBe('断网');
    expect(flow.site.value).toBe('S1');
    const scan = flow.scan('C2');
    flow.clear(); await scan;
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(flow.vehicle.value).toBeNull();
    expect(flow.candidates.value).toEqual([]);
  });

  it('料箱和绑定料箱的库位均不接受', async () => {
    const flow = useLogisticsCreation();
    const box = { ...car('B1', 3), containerType: 'BOX' as const };
    for (const code of ['B1', 'S1']) {
      vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), object: box });
      await flow.scan(code);
      expect(flow.site.value).toBe('');
      expect(flow.vehicle.value).toBeNull();
      expect(flow.candidates.value).toEqual([]);
    }
    await flow.scan('S1');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(locations.getContainer).not.toHaveBeenCalled();
  });

  it('空库位可预选，补扫以新候选及车辆版本为准，禁止扫码发单或复用旧行', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), requiresVehicleScan: true, object: null,
      eligibility: { allowed: false, reason: '请补扫' }, vendor: 'HIKVISION' });
    await flow.scan(' S1 ');
    expect(flow.hint.value).toBe('请补扫料车');
    const targets = flow.candidates.value;
    expect(targets).toHaveLength(2);
    flow.filter('D2');
    await flow.submit(targets[1]);
    expect(flow.preselected.value).toEqual(targets[1]);
    await flow.scan(' C2 ');
    expect(flow.replacement.value).toBeNull();
    expect(flow.search.value).toBe('D2');
    expect(flow.preselected.value).toBe(flow.visible.value[0]);
    expect(vi.mocked(api.getOptions).mock.calls).toEqual([['S1'], ['S1', 'C2']]);
    await flow.submit(targets[1]);
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.visible.value[0]);
    expect(api.create).toHaveBeenCalledWith({ requestId: expect.any(String), version: 27, vendor: 'STANDARD', taskType: 'GENERAL',
      object: { containerCode: 'C2', containerType: 'VEHICLE' }, originLocationCode: 'S1', destinationLocationCode: 'D2',
      bindingSnapshot: 'X'.repeat(64), destinationMode: 'SPECIFIED' });
    expect(flow.site.value).toBe('');
  });

  it('预选目标不在新候选中时清空预选及失效筛选，不能自动发单', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), requiresVehicleScan: true, object: undefined, eligibility: { allowed: false } });
    await flow.scan('S1'); flow.filter('D2'); await flow.submit(flow.visible.value[0]);
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), bindingSnapshot: 'B'.repeat(64), destinations: original().destinations.slice(0, 1) });
    await flow.scan('C1');
    expect(flow.preselected.value).toBeNull(); expect(flow.visible.value[0].locationCode).toBe('D1');
    expect(flow.notice.value?.text).toContain('重新选择'); expect(api.create).not.toHaveBeenCalled();
  });

  it('重扫其他库位的车，取消保留原组合，确认整体切换。冲突后刷新重选，不串用发货单号', async () => {
    const flow = useLogisticsCreation();
    flow.setShipment('C1', 'SHIP1'); await flow.scan('S1');
    const targets = flow.candidates.value;
    const replacement = { ...original(), object: { ...car('C2', 19), location: site('S2') },
      bindingSnapshot: 'Y'.repeat(64), destinations: original().destinations.slice(1) };
    vi.mocked(api.getOptions).mockResolvedValueOnce(replacement).mockResolvedValueOnce(replacement);
    await flow.scan('C2');
    expect(flow.replacement.value?.vehicle?.containerCode).toBe('C2');
    await flow.submit(targets[0]); flow.cancelReplacement();
    expect(flow.vehicle.value?.containerCode).toBe('C1'); expect(flow.candidates.value).toBe(targets);
    await flow.scan('C2'); flow.confirmReplacement();
    expect(flow.vehicle.value?.containerCode).toBe('C2'); expect(flow.site.value).toBe('S1');
    expect(flow.candidates.value).toHaveLength(1); expect(api.create).not.toHaveBeenCalled();
    vi.mocked(api.create).mockRejectedValueOnce(new ApiRequestError('目标被占用', 409));
    await flow.submit(flow.candidates.value[0]);
    expect(flow.notice.value?.text).toContain('目标被占用');
    expect(vi.mocked(api.create).mock.calls[0][0]).toMatchObject({ version: 19, bindingSnapshot: 'Y'.repeat(64) });
    await flow.submit(targets[1]); await flow.refresh();
    expect(api.create).toHaveBeenCalledOnce();
    await flow.submit(flow.candidates.value[1]);
    const last = vi.mocked(api.create).mock.calls[1][0];
    expect(last).toMatchObject({ version: 27, originLocationCode: 'S1', destinationLocationCode: 'D2', object: { containerCode: 'C2' }, bindingSnapshot: 'X'.repeat(64) });
    expect(last.requestId).not.toBe(vi.mocked(api.create).mock.calls[0][0].requestId);
    expect(last).not.toHaveProperty('shippingNo');
    expect(api.getOptions).toHaveBeenLastCalledWith('S1', 'C2');
  });

  it('重扫同车更新版本，误扫或快照缺失、起点或车号不符均不破坏原组合', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1'); await flow.scan('C1');
    expect(flow.vehicle.value?.version).toBe(27); expect(flow.replacement.value).toBeNull();
    const previous = flow.options.value;
    const next = { ...original(), object: car('C9', 5), bindingSnapshot: 'A'.repeat(64) };
    vi.mocked(api.getOptions).mockRejectedValueOnce(new Error('请扫描料车'))
      .mockResolvedValueOnce({ ...next, object: { ...car('B1', 4), containerType: 'BOX' } })
      .mockResolvedValueOnce({ ...next, eligibility: { allowed: false, reason: '料车不可用' } })
      .mockResolvedValueOnce({ ...next, bindingSnapshot: undefined })
      .mockResolvedValueOnce({ ...next, bindingSnapshot: 'x'.repeat(63) })
      .mockResolvedValueOnce({ ...next, origin: site('S2') })
      .mockResolvedValueOnce({ ...next, object: car('C8', 5) });
    for (const code of ['S2', 'B1', 'C9', 'C9', 'C9', 'C9', 'C9']) {
      await flow.scan(code);
      expect(flow.notice.value?.error).toBe(true); expect(flow.options.value).toBe(previous);
      expect(flow.replacement.value).toBeNull();
    }
    expect(api.create).not.toHaveBeenCalled();
  });

  it('空库位也必须校验首扫目标的层级和来源，不能通过补扫绕过', async () => {
    const flow = useLogisticsCreation();
    const data = original();
    data.destinations[0].location.floorCode = '';
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...data, requiresVehicleScan: true, object: null });
    await flow.scan('S1');
    expect(flow.site.value).toBe('');
    expect(flow.notice.value?.text).toContain('层级');
  });

  it('清空后丢弃旧料车、目标和迟到的补扫结果', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), requiresVehicleScan: true, object: null });
    await flow.scan('S1');
    let resolve!: (data: LogisticsOptions) => void;
    vi.mocked(api.getOptions).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const supplement = flow.scan('C2');
    await vi.waitFor(() => expect(api.getOptions).toHaveBeenCalledWith('S1', 'C2'));
    flow.clear();
    const next = original();
    next.origin = site('S2');
    next.destinations.shift();
    vi.mocked(api.getOptions).mockResolvedValueOnce(next);
    await flow.scan('S2');
    resolve({ ...original(), object: car('C2', 27), bindingSnapshot: 'Z'.repeat(64) });
    await supplement;
    expect(flow.site.value).toBe('S2');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.candidates.value.map(item => item.locationCode)).toEqual(['D2']);
    expect(flow.replacement.value).toBeNull();
    expect(vi.mocked(api.getOptions).mock.calls).toEqual([['S1'], ['S1', 'C2'], ['S2']]);
  });

  it('首扫库位不匹配、含糊或缺失时不接受返回的料车及目标', async () => {
    const flow = useLogisticsCreation();
    for (const origin of [site('S2'), site('C1'), null]) {
      vi.mocked(api.getOptions).mockResolvedValueOnce(Object.assign(original(), { origin }));
      await flow.scan(origin?.locationCode === 'C1' ? 'C1' : 'S1');
      expect(flow.site.value).toBe('');
      expect(flow.notice.value?.error).toBe(true);
      expect(flow.options.value).toBeNull();
    }
  });

  it.each([403, 408, 503])('首扫请求失败 %s 不视作空闲', async status => {
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('不可查询', status));
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    expect(flow.hint.value).toBe('请扫描起始库位或料车');
    expect(locations.getContainer).not.toHaveBeenCalled();
    expect(locations.getLocation).not.toHaveBeenCalled();
  });

});
