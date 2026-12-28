import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';
import { locationBindingApi as locations } from '../locationBinding';
import { logisticsApi as api, type LogisticsOptions } from '../logistics';
import { ApiRequestError } from '../nariRequest';

const eligibility = { allowed: true };
const car = (code: string, version: number) => ({ containerCode: code, containerType: 'VEHICLE' as const, version });
const site = (code: string) => ({ locationCode: code, locationName: '起点' });
const original = (): LogisticsOptions => ({
  object: car('C1', 5), origin: site('S1'), vendor: 'STANDARD', taskType: 'GENERAL', eligibility,
  returnLineSideEligibility: { allowed: false, reason: '不适用' },
  destinations: ['D1', 'D2'].map(code => ({ recommended: code === 'D1', location: {
    locationCode: code, locationName: '目标' + code, floorCode: 'F1', floorName: '一楼', areaCode: 'A', areaName: '接驳区'
  } }))
});

beforeEach(() => {
  vi.spyOn(api, 'getOptions').mockResolvedValue(original());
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

describe('首扫起始库位，补扫及重扫料车只更新页面', () => {
  it('料车有无库位均不能首扫，料箱和绑定料箱的库位也不接受', async () => {
    const flow = useLogisticsCreation();
    for (const origin of [site('S1'), null]) {
      vi.mocked(api.getOptions).mockResolvedValueOnce(Object.assign(original(), { origin }));
      await flow.scan('C1');
      expect(flow.notice.value?.text).toContain('请先扫描起始库位');
      expect(flow.options.value).toBeNull();
    }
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

  it('空库位先展示目标，补扫前不能发单，补扫后使用首扫目标与料车版本', async () => {
    const flow = useLogisticsCreation();
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...original(), object: null, vendor: 'HIKVISION' });
    await flow.scan(' S1 ');
    expect(flow.hint.value).toBe('请补扫料车');
    const targets = flow.candidates.value;
    expect(targets).toHaveLength(2);
    await flow.submit(targets[0]);
    expect(api.create).not.toHaveBeenCalled();
    flow.filter('D2');
    await flow.scan(' C2 ');
    expect(flow.replacement.value).toBeNull();
    expect(flow.search.value).toBe('D2');
    expect(flow.candidates.value).toBe(targets);
    expect(locations.getContainer).toHaveBeenCalledWith('C2');
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(api.create).not.toHaveBeenCalled();
    await flow.submit(targets[1]);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ version: 27, vendor: 'HIKVISION',
      object: { containerCode: 'C2', containerType: 'VEHICLE' }, originLocationCode: 'S1', destinationLocationCode: 'D2' }));
    expect(flow.site.value).toBe('');
  });

  it('重扫已关联其他库位的料车，取消保留原车，确认仅换本次料车，发单时不串用发货单号', async () => {
    const flow = useLogisticsCreation();
    flow.setShipment('C1', 'SHIP1');
    await flow.scan('S1');
    const targets = flow.candidates.value;
    vi.mocked(locations.getContainer).mockResolvedValue({ container: { ...car('C2', 19), location: site('S2') },
      eligibility: { allowed: false, reason: '已绑定其他库位' } });
    await flow.scan('C2');
    expect(flow.replacement.value?.containerCode).toBe('C2');
    await flow.submit(targets[0]);
    flow.cancelReplacement();
    expect(flow.vehicle.value?.containerCode).toBe('C1');
    await flow.scan('C2');
    flow.confirmReplacement();
    expect(flow.vehicle.value?.containerCode).toBe('C2');
    expect(flow.site.value).toBe('S1');
    expect(flow.candidates.value).toBe(targets);
    expect(api.create).not.toHaveBeenCalled();
    vi.mocked(api.create).mockRejectedValueOnce(new ApiRequestError('目标被占用', 409));
    await flow.submit(targets[0]);
    expect(flow.notice.value?.text).toBe('目标被占用');
    expect(flow.candidates.value).toBe(targets);
    expect(api.create).toHaveBeenCalledOnce();
    await flow.submit(targets[1]);
    const last = vi.mocked(api.create).mock.calls[1][0];
    expect(last).toMatchObject({ version: 19, originLocationCode: 'S1', destinationLocationCode: 'D2', object: { containerCode: 'C2' } });
    expect(last).not.toHaveProperty('shippingNo');
    expect(api.getOptions).toHaveBeenCalledOnce();
  });

  it('重扫同一料车可更新版本，误扫库位、料箱或查询失败不破坏原组合', async () => {
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    await flow.scan('C1');
    expect(flow.vehicle.value?.version).toBe(27);
    expect(flow.replacement.value).toBeNull();
    vi.mocked(locations.getContainer)
      .mockRejectedValueOnce(new Error('请扫描料车'))
      .mockResolvedValueOnce({ container: { ...car('B1', 4), containerType: 'BOX' }, eligibility })
      .mockResolvedValueOnce({ container: car('C9', 5), eligibility: { allowed: false, reason: '料车不可用' } });
    for (const code of ['S1', 'S2', 'B1', 'C9']) {
      await flow.scan(code);
      expect(flow.notice.value?.error).toBe(true);
      expect(flow.vehicle.value?.containerCode).toBe('C1');
      expect(flow.site.value).toBe('S1');
      expect(flow.candidates.value).toHaveLength(2);
    }
    expect(api.getOptions).toHaveBeenCalledOnce();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('空库位也必须校验首扫目标的层级和来源，不能通过补扫绕过', async () => {
    const flow = useLogisticsCreation();
    const data = original();
    data.destinations[0].location.floorCode = '';
    vi.mocked(api.getOptions).mockResolvedValueOnce({ ...data, object: null });
    await flow.scan('S1');
    expect(flow.site.value).toBe('');
    expect(flow.notice.value?.text).toContain('层级');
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

  it.each([403, 408, 503])('首扫请求失败 %s 不视作空闲', async status => {
    vi.mocked(api.getOptions).mockRejectedValueOnce(new ApiRequestError('不可查询', status));
    const flow = useLogisticsCreation();
    await flow.scan('S1');
    expect(flow.hint.value).toBe('请扫描起始库位');
    expect(locations.getContainer).not.toHaveBeenCalled();
    expect(locations.getLocation).not.toHaveBeenCalled();
  });

});
