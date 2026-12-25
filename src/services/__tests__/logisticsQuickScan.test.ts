import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';
import { locationBindingApi as locations, type LocationContainers } from '../locationBinding';
import { logisticsApi as api, type LogisticsOptions } from '../logistics';
import { ApiRequestError } from '../nariRequest';

const eligibility = { allowed: true };
const car = (code: string, version: number) => ({ containerCode: code, containerType: 'VEHICLE' as const, version });
const site = (code: string) => ({ locationCode: code, locationName: '起点' });
const free = (code: string): LocationContainers => ({
  location: site(code), version: 78, occupied: false, eligibility, relatedTasks: [], unbindEligibility: { allowed: false, reason: '空闲' }
});
const original = (): LogisticsOptions => ({
  object: car('C1', 5), origin: site('S1'), vendor: 'STANDARD', taskType: 'GENERAL', eligibility,
  returnLineSideEligibility: { allowed: false, reason: '不适用' },
  destinations: ['D1', 'D2'].map(code => ({ recommended: code === 'D1', location: {
    locationCode: code, locationName: '目标' + code, floorCode: 'F1', floorName: '一楼', areaCode: 'A', areaName: '接驳区'
  } }))
});

beforeEach(() => {
  vi.spyOn(api, 'getOptions').mockResolvedValue(original());
  vi.spyOn(locations, 'getLocation').mockImplementation(async code => free(code));
  vi.spyOn(locations, 'getContainer').mockImplementation(async code => ({ container: car(code, 27), eligibility }));
  vi.spyOn(locations, 'bind');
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
  expect(locations.bind).not.toHaveBeenCalled();
  expect(locations.unbind).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('发起运输只在点选目标时写入', () => {
  it('首扫料车即使能查到完整车位和目标也拒绝，随后能正常扫起始库位', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('C1');
    expect(flow.notice.value?.text).toContain('请先扫描起始库位');
    expect(flow.site.value).toBe('');
    expect(flow.vehicle.value).toBeNull();
    expect(flow.options.value).toBeNull();
    expect(flow.candidates.value).toHaveLength(0);
    expect(locations.getContainer).not.toHaveBeenCalled();
    await flow.scan(' S1 ');
    expect(flow.site.value).toBe('S1');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.candidates.value).toHaveLength(2);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('清空后只接受新的起始库位，丢弃旧料车、目标和迟到的补扫结果', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), object: null });
    await flow.scan('S1');
    let resolve!: (data: Awaited<ReturnType<typeof locations.getContainer>>) => void;
    vi.mocked(locations.getContainer).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const supplement = flow.scan('C2');
    flow.clear();
    const next = original();
    next.origin = site('S2');
    next.destinations.shift();
    vi.mocked(api.getOptions).mockResolvedValueOnce(next);
    await flow.scan('S2');
    resolve({ container: car('C2', 27), eligibility });
    await supplement;
    expect(flow.site.value).toBe('S2');
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.candidates.value.map(item => item.locationCode)).toEqual(['D2']);
    expect(flow.replacement.value).toBeNull();
    expect(vi.mocked(api.getOptions).mock.calls).toEqual([['S1'], ['S2']]);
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

  it('首扫库位后重扫料车，取消保留搜索条件，确认使用原库位目标和新车版本', async () => {
    const flow = useLogisticsCreation();
    flow.setShipment('C1', 'SHIP-1');
    await flow.scan('S1');
    const before = flow.candidates.value;
    flow.filter('D2');
    await flow.scan('C2');
    expect(flow.replacement.value?.containerCode).toBe('C2');
    flow.cancelReplacement();
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(flow.site.value).toBe('S1');
    expect(flow.search.value).toBe('D2');
    await flow.scan(' C2 ');
    flow.confirmReplacement();
    expect(flow.search.value).toBe('');
    expect(flow.candidates.value).toEqual(before);
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.candidates.value[1]);
    expect(api.create).toHaveBeenCalledOnce();
    expect(api.create).toHaveBeenCalledWith({
      requestId: expect.any(String), object: { containerType: 'VEHICLE', containerCode: 'C2' },
      version: 27, vendor: 'STANDARD', taskType: 'GENERAL', originLocationCode: 'S1',
      destinationMode: 'SPECIFIED', destinationLocationCode: 'D2'
    });
    expect(flow.paired.value).toBe(false);
    expect(flow.shipment.value).toBeNull();
    expect(flow.hint.value).toBe('请扫描起始库位');
    expect(flow.notice.value).toEqual({ text: '运输任务已创建', error: false });
  });

  it('空库位补扫后再换车，全程只按首扫库位查询一次目标', async () => {
    const partial = { ...original(), object: null };
    vi.mocked(api.getOptions).mockResolvedValueOnce(partial);
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    expect(locations.getLocation).toHaveBeenCalledWith('S1');
    expect(flow.hint.value).toBe('请补扫料车');
    expect(flow.candidates.value).toHaveLength(0);
    await flow.scan('C1');
    expect(flow.paired.value).toBe(true);
    expect(flow.candidates.value).toEqual(partial.destinations.map(item => item.location));
    await flow.scan('C2');
    flow.confirmReplacement();
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(api.getOptions).toHaveBeenCalledWith('S1');
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.candidates.value[0]);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ version: 27, originLocationCode: 'S1',
      object: { containerCode: 'C2', containerType: 'VEHICLE' }, destinationLocationCode: 'D1' }));
  });

  it('首次库位查询失败但核实为空时可补扫，无目标不按车兜底，刷新仍按库位查', async () => {
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('尚未绑定', 409));
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    await flow.scan('C2');
    expect(flow.vehicle.value?.containerCode).toBe('C2');
    expect(flow.site.value).toBe('S1');
    expect(flow.issue.value).toBe('尚未绑定');
    expect(flow.candidates.value).toHaveLength(0);
    expect(api.getOptions).toHaveBeenCalledOnce();
    await flow.refresh();
    expect(vi.mocked(api.getOptions).mock.calls).toEqual([['S1'], ['S1']]);
    expect(flow.vehicle.value?.containerCode).toBe('C2');
    expect(flow.candidates.value).toHaveLength(2);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('库位返回空目标时，补扫或换车不会改用料车的候选', async () => {
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), object: undefined, destinations: [] });
    const flow = useLogisticsCreation();
    await flow.scan('S1'); await flow.scan('C1'); await flow.scan('C2'); flow.confirmReplacement();
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(flow.candidates.value).toHaveLength(0);
    expect(flow.issue.value).toContain('没有可达');
    expect(api.create).not.toHaveBeenCalled();
  });

  it.each([403, 408, 503])('首扫请求失败 %s 不视作空闲', async status => {
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('不可查询', status));
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    expect(flow.hint.value).toBe('请扫描起始库位');
    expect(locations.getContainer).not.toHaveBeenCalled();
    expect(locations.getLocation).not.toHaveBeenCalled();
  });

  it('冲突或缺少料车时须独立确认库位空闲且允许操作', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('存在冲突', 409));
    vi.mocked(locations.getLocation).mockResolvedValueOnce({ ...free('S1'), occupied: true });
    await flow.scan('S1');
    expect(flow.site.value).toBe('');
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), object: null });
    vi.mocked(locations.getLocation).mockResolvedValueOnce({ ...free('S1'), eligibility: { allowed: false, reason: '已预占' } });
    await flow.scan('S1');
    expect(flow.notice.value?.text).toBe('已预占');
    expect(flow.site.value).toBe('');
    expect(flow.options.value).toBeNull();
  });

  it('首扫后拒绝重复码、其他库位和已绑定料车，保留原组合及目标', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1'); await flow.scan('C1'); await flow.scan('S1');
    expect(locations.getContainer).not.toHaveBeenCalled();
    vi.mocked(locations.getContainer).mockRejectedValueOnce(new ApiRequestError('不是料车', 404));
    await flow.scan('S2');
    expect(locations.getLocation).not.toHaveBeenCalled();
    expect(flow.notice.value?.text).toBe('不是料车');
    expect(flow.site.value).toBe('S1');
    expect(flow.replacement.value).toBeNull();
    expect(flow.candidates.value).toHaveLength(2);
    vi.mocked(locations.getContainer).mockResolvedValueOnce({ container: { ...car('C2', 1), location: site('S3') }, eligibility });
    await flow.scan('C2');
    expect(flow.replacement.value).toBeNull();
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('目标被抢占时刷新首扫候选，保留更正组合，拒绝点击旧目标，不自动重发', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1'); await flow.scan('C2'); flow.confirmReplacement();
    const stale = flow.candidates.value[0];
    const next = original();
    next.destinations.shift(); next.object.version++;
    vi.mocked(api.getOptions).mockResolvedValueOnce(next);
    vi.mocked(api.create).mockRejectedValueOnce(new ApiRequestError('目标被占用', 409));
    await flow.submit(stale);
    expect(api.getOptions).toHaveBeenLastCalledWith('S1');
    expect(flow.site.value).toBe('S1');
    expect(flow.vehicle.value?.containerCode).toBe('C2');
    expect(flow.candidates.value.map(item => item.locationCode)).toEqual(['D2']);
    await flow.submit(stale);
    expect(api.create).toHaveBeenCalledOnce();
    await flow.submit(flow.candidates.value[0]);
    expect(api.create).toHaveBeenLastCalledWith(expect.objectContaining({ originLocationCode: 'S1', version: 27, destinationLocationCode: 'D2' }));
  });

  it('重扫料车后手动刷新仍按起点查目标，并单独核对新料车版本', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1'); await flow.scan('C2'); flow.confirmReplacement();
    vi.mocked(locations.getContainer).mockResolvedValueOnce({ container: car('C2', 32), eligibility });
    await flow.refresh();
    expect(api.getOptions).toHaveBeenLastCalledWith('S1');
    expect(locations.getContainer).toHaveBeenLastCalledWith('C2');
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(flow.candidates.value[0]);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ version: 32, object: { containerCode: 'C2', containerType: 'VEHICLE' } }));
  });
});
