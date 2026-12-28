import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { locationBindingApi as locations } from '../locationBinding';
import { ApiRequestError } from '../nariRequest';
import LandmarkPage from '../../pages/landmark-query/index.vue';
import { landmarkQueryApi as api, type Landmark } from '../landmarkQuery';

const hooks = vi.hoisted(() => ({ show: [] as (() => void)[], hide: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({
  onBackPress: vi.fn(), onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn)
}));
const row = (n: number, floor = 1): Landmark => ({
  locationId: String(n), locationCode: 'LM-' + floor + '-' + n, locationName: '接驳位', floorNumber: floor, free: n % 4 === 1, status: n % 4 === 1 ? 'FREE' : 'OCCUPIED'
});
const records = (n: number, floor = 1) => Array.from({ length: n }, (_, i) => row(i + 1, floor));
const page = <T>(rows: T[], current = 1) => ({
  records: rows.slice((current - 1) * 100, current * 100), total: rows.length, current, pages: Math.ceil(rows.length / 100), size: 100
});
function open() {
  const wrapper = mount(LandmarkPage, { global: { stubs: {
    picker: { name: 'Picker', template: '<div><slot /></div>' }, 'scroll-view': { template: '<div><slot /></div>' }
  } } });
  hooks.show.forEach(fn => fn());
  return wrapper;
}
beforeEach(() => {
  vi.stubGlobal('uni', { getStorageSync: () => '' });
  hooks.show.length = hooks.hide.length = 0;
  vi.spyOn(api, 'floors').mockImplementation(async floor => page([{ id: '9007199254741001', floorNumber: floor }]));
  vi.spyOn(api, 'areas').mockResolvedValue(page([]));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('loads every page of the selected floor and area, groups by ID, and keeps unmatched floor rows', async () => {
  const rows = records(205);
  vi.mocked(api.areas).mockResolvedValue(page([{ areaCode: 'A', areaName: '装配区' }, { areaCode: 'B', areaName: '库房区' }]));
  const list = vi.spyOn(api, 'list').mockImplementation(async (_scope, _floor, n, area) => {
    const members = area === 'A' ? rows.slice(0, 103) : area === 'B' ? [rows[0], rows[103], row(999)] : rows;
    // Per-area responses identify membership; the status shown comes from the full-floor query.
    return page(area ? members.map(r => ({ ...r, status: 'OCCUPIED' as const })) : members, n);
  });
  const view = open();
  try {
    await flushPromises();
    expect(view.findAll('.floors button').map(b => b.text())).toEqual(['一楼', '二楼', '三楼', '四楼']);
    expect(view.get('.floors .selected').text()).toBe('一楼');
    expect(view.get('.total').text()).toBe('共 205 个');
    expect(view.findAll('.tile')).toHaveLength(205); expect(view.text()).not.toContain('加载更多');
    expect(view.get('.legend').text()).toBe('空闲占用');
    const groups = view.findAll('.area');
    expect(groups.map(g => g.get('.heading').text())).toEqual(['一楼', '一楼 / 装配区', '一楼 / 库房区']);
    expect(groups[0].text()).toContain('LM-1-205'); expect(groups[0].get('.tile-status').text()).toBe('空闲');
    expect(groups[1].findAll('.tile')).toHaveLength(102); expect(groups[2].get('.code').text()).toBe('LM-1-104');
    expect(view.text()).not.toContain('LM-1-999');
    expect(list.mock.calls.map(args => [args[2], args[3]])).toEqual([[1, undefined], [2, undefined], [3, undefined], [1, 'A'], [2, 'A'], [1, 'B']]);
    expect(api.areas).toHaveBeenCalledWith('9007199254741001', 1);
    await view.get('.list').trigger('scrolltolower'); expect(list).toHaveBeenCalledTimes(6);
  } finally { view.unmount(); }
});

it('keeps the full board usable if the area lookup fails, and retries grouping on refresh', async () => {
  const rows = [row(1), row(2)];
  const list = vi.spyOn(api, 'list').mockImplementation(async (_scope, _floor, _n, area) => page(area ? [rows[1]] : rows));
  vi.mocked(api.areas).mockRejectedValueOnce(new Error('没有区域读取权限')).mockResolvedValue(page([{ areaCode: '真实区域', areaName: '冲压区' }]));
  const view = open();
  try {
    await flushPromises();
    expect(view.get('[role="alert"]').text()).toContain('没有区域读取权限');
    expect(view.get('.heading').text()).toBe('一楼'); expect(view.findAll('.tile')).toHaveLength(2);
    await view.get('.list-state button').trigger('tap'); await flushPromises();
    expect(view.findAll('.heading').map(g => g.text())).toEqual(['一楼', '一楼 / 冲压区']);
    expect(list).toHaveBeenLastCalledWith('ALL', 1, 1, '真实区域');
  } finally { view.unmount(); }
});

it('preserves the active scope, ignores late responses, and stops loading hidden or superseded pages', async () => {
  const slow = Promise.withResolvers<ReturnType<typeof page<Landmark>>>();
  const hidden = Promise.withResolvers<ReturnType<typeof page<Landmark>>>();
  const list = vi.spyOn(api, 'list').mockReturnValueOnce(slow.promise)
    .mockImplementation(async (_scope, floor) => page([row(1, floor)]));
  const view = open();
  try {
    await view.findAll('.floors button')[2].trigger('tap'); await flushPromises();
    const picker = view.findComponent({ name: 'Picker' });
    picker.vm.$emit('change', { detail: { value: 1 } }); await flushPromises();
    slow.resolve(page(records(120))); await flushPromises();
    expect(view.get('.code').text()).toBe('LM-3-1'); expect(list).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenLastCalledWith('STANDARD', 3, 1, undefined);
    list.mockReturnValueOnce(hidden.promise);
    await view.get('.refresh').trigger('tap');
    await view.get('.list').trigger('refresherrefresh'); expect(list).toHaveBeenCalledTimes(4);
    hooks.hide.forEach(fn => fn()); hidden.resolve(page(records(101, 3))); await flushPromises();
    expect(list).toHaveBeenCalledTimes(4);
    hooks.show.forEach(fn => fn()); await flushPromises();
    expect(list).toHaveBeenLastCalledWith('STANDARD', 3, 1, undefined); expect(view.findAll('.tile')).toHaveLength(1);
  } finally { view.unmount(); }
});

it('rejects incomplete floor pages, retains the last successful refresh and never shows a partial floor as complete', async () => {
  const list = vi.spyOn(api, 'list').mockResolvedValueOnce(page([row(7)]))
    .mockResolvedValueOnce(page(records(101))).mockResolvedValueOnce({ ...page(records(101), 2), records: [] })
    .mockResolvedValueOnce(page([]));
  const view = open();
  try {
    await flushPromises(); await view.get('.refresh').trigger('tap'); await flushPromises();
    expect(view.get('[role="alert"]').text()).toContain('分页数据不完整');
    expect(view.get('.code').text()).toBe('LM-1-7'); expect(view.get('.total').text()).toBe('共 1 个');
    await view.get('.list-state button').trigger('tap'); await flushPromises();
    expect(view.text()).toContain('暂无地标'); expect(view.get('.total').text()).toBe('共 0 个');
    expect(list).toHaveBeenCalledTimes(4); expect(api.floors).toHaveBeenCalledOnce();
  } finally { view.unmount(); }
});

it('仅显示有效地标，状态空闲但 free 未确认时保守显示占用', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(page([{ ...row(1), free: false }, { ...row(2), enabled: false }]));
  const view = open();
  try {
    await flushPromises();
    expect(view.findAll('.tile')).toHaveLength(1);
    expect(view.get('.tile-status').text()).toBe('占用');
  } finally { view.unmount(); }
});

const version = '0123456789abcdef'.repeat(4);
const occupied = (floor = 1): Landmark => ({ ...row(2, floor), containerCode: '0001', bindingVersion: version });
const receipt = (requestId: string) => ({ requestId, affectedCount: 1, processedTime: new Date().toISOString() });

it('占用且有直接绑定才可释放，预占、传感器有物、版本缺失或异常均只展示', async () => {
  const rows = [
    { ...occupied(), status: 'FREE' as const, free: true, containerCode: null },
    { ...occupied(), status: 'FREE' as const, free: true, bindingVersion: null }, { ...occupied(), status: 'RESERVED' as Landmark['status'] },
    { ...occupied(), status: 'UNKNOWN' as Landmark['status'] }, { ...occupied(), free: true }, row(2), { ...occupied(), containerCode: null, bindingVersion: null },
    { ...occupied(), containerCode: ' ' }, { ...occupied(), bindingVersion: null }, { ...occupied(), bindingVersion: 'a'.repeat(63) },
    { ...occupied(), bindingVersion: 'G'.repeat(64) }
  ].map((item, index) => ({ ...item, locationId: String(index + 1), locationCode: 'LM-' + index }));
  vi.spyOn(api, 'list').mockResolvedValue(page(rows));
  const lookup = vi.spyOn(locations, 'getLocation');
  const unbind = vi.spyOn(api, 'unbindByLocation');
  const view = open();
  try {
    await flushPromises();
    expect(view.findAll('.tile')).toHaveLength(rows.length);
    for (const tile of view.findAll('.tile')) {
      expect(tile.get('.tile-status').text()).toBe('占用');
      expect(tile.attributes('role')).toBeUndefined();
      await tile.trigger('tap');
      expect(view.find('.modal').exists()).toBe(false);
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(unbind).not.toHaveBeenCalled();
  } finally { view.unmount(); }
});

it('弹窗直接展示整层列表中的容器，选择否不请求，确认只用该行绑定版本并保留楼层和范围刷新', async () => {
  const list = vi.spyOn(api, 'list').mockImplementation(async (_scope, floor, _page, area) =>
    page([area ? { ...occupied(floor), containerCode: '其他容器', bindingVersion: 'f'.repeat(64) } : occupied(floor)]));
  vi.mocked(api.areas).mockResolvedValue(page([{ areaCode: '01', areaName: '接驳区' }]));
  const lookup = vi.spyOn(locations, 'getLocation');
  const oldUnbind = vi.spyOn(locations, 'unbind');
  const write = Promise.withResolvers<ReturnType<typeof receipt>>();
  const unbind = vi.spyOn(api, 'unbindByLocation').mockReturnValue(write.promise);
  const view = open();
  try {
    await flushPromises();
    await view.findAll('.floors button')[2].trigger('tap'); await flushPromises();
    view.findComponent({ name: 'Picker' }).vm.$emit('change', { detail: { value: 1 } }); await flushPromises();
    list.mockClear();
    await view.get('.tile[role="button"]').trigger('tap');
    expect(view.get('.modal-title').text()).toBe('是否要释放当前库位？');
    expect(view.get('.modal').text()).toContain('LM-3-2');
    expect(view.get('.modal').text()).toContain('绑定容器：0001');
    expect(view.get('.modal').text()).not.toContain(version);
    await view.get('.cancel').trigger('tap');
    expect(view.find('.modal').exists()).toBe(false);
    expect(unbind).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    await view.get('.tile').trigger('tap');
    await view.get('.danger').trigger('tap');
    expect(view.get('.danger').attributes('disabled')).toBeDefined();
    expect(view.get('.cancel').attributes('disabled')).toBeDefined();
    await view.get('.danger').trigger('tap');
    expect(unbind).toHaveBeenCalledOnce();
    const [input] = unbind.mock.calls[0];
    expect(input).toEqual({ requestId: expect.stringMatching(/^[a-f0-9-]{36}$/i), locationCode: 'LM-3-2', bindingVersion: version });
    list.mockResolvedValue(page([{ ...row(2, 3), status: 'OCCUPIED' }]));
    write.resolve(receipt(input.requestId)); await flushPromises();
    expect(view.find('.modal').exists()).toBe(false);
    expect(view.text()).toContain('库位释放成功');
    expect(list).toHaveBeenCalledWith('STANDARD', 3, 1, undefined);
    expect(view.get('.tile-status').text()).toBe('占用');
    expect(lookup).not.toHaveBeenCalled();
    expect(oldUnbind).not.toHaveBeenCalled();
  } finally { view.unmount(); }
});

it('409 后刷新并丢弃旧请求，只有核对新容器且再次确认后才用新版本和新请求号', async () => {
  const replacement = { ...occupied(), containerCode: '0002', bindingVersion: 'b'.repeat(64) };
  const list = vi.spyOn(api, 'list').mockResolvedValueOnce(page([occupied()])).mockResolvedValue(page([replacement]));
  const unbind = vi.spyOn(api, 'unbindByLocation').mockRejectedValueOnce(new ApiRequestError('绑定已变化', 409))
    .mockImplementation(async input => receipt(input.requestId));
  const view = open();
  try {
    await flushPromises();
    await view.get('.tile').trigger('tap'); await view.get('.danger').trigger('tap'); await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
    expect(view.get('[role="alert"]').text()).toContain('绑定已变化');
    expect(view.get('[role="alert"]').text()).toContain('重新确认');
    expect(view.find('.modal').exists()).toBe(false);
    await view.get('.tile').trigger('tap');
    expect(view.get('.modal').text()).toContain('绑定容器：0002');
    expect(unbind).toHaveBeenCalledOnce();
    await view.get('.danger').trigger('tap'); await flushPromises();
    const [first, second] = unbind.mock.calls.map(([input]) => input);
    expect(first.bindingVersion).toBe(version);
    expect(second.bindingVersion).toBe(replacement.bindingVersion);
    expect(second.requestId).not.toBe(first.requestId);
  } finally { view.unmount(); }
});

it('超时、回执不一致和关闭弹窗再打开同一绑定均只手动重试原请求', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(page([occupied()]));
  const unbind = vi.spyOn(api, 'unbindByLocation')
    .mockRejectedValueOnce(new ApiRequestError('请求超时', 408))
    .mockResolvedValueOnce(receipt('wrong'))
    .mockImplementation(async input => receipt(input.requestId));
  const view = open();
  try {
    await flushPromises();
    await view.get('.tile').trigger('tap'); await view.get('.danger').trigger('tap'); await flushPromises();
    expect(view.get('.reason').text()).toContain('请求超时');
    const original = { ...unbind.mock.calls[0][0] };
    await view.get('.cancel').trigger('tap'); await flushPromises();
    await view.get('.tile').trigger('tap');
    expect(view.get('.danger').text()).toBe('重试原请求');
    expect(unbind).toHaveBeenCalledOnce();
    await view.get('.danger').trigger('tap'); await flushPromises();
    expect(view.get('.reason').text()).toContain('回执不完整');
    await view.get('.danger').trigger('tap'); await flushPromises();
    expect(unbind.mock.calls).toEqual([[original], [original], [original]]);
    expect(view.text()).toContain('库位释放成功');
  } finally { view.unmount(); }
});

it('分组期间可确认释放，刷新失败旧卡片不能再次解绑，旧区域分组迟到无效', async () => {
  const grouping = Promise.withResolvers<Awaited<ReturnType<typeof api.areas>>>();
  vi.mocked(api.areas).mockReturnValueOnce(grouping.promise);
  vi.spyOn(api, 'list').mockResolvedValueOnce(page([occupied()])).mockRejectedValueOnce(new Error('地标服务不可用'));
  const unbind = vi.spyOn(api, 'unbindByLocation').mockImplementation(async input => receipt(input.requestId));
  const view = open();
  try {
    await flushPromises();
    await view.get('.tile').trigger('tap'); await view.get('.danger').trigger('tap'); await flushPromises();
    grouping.resolve(page([])); await flushPromises();
    expect(view.get('[role="alert"]').text()).toContain('库位已释放，刷新失败：地标服务不可用');
    await view.get('.tile').trigger('tap');
    expect(view.find('.modal').exists()).toBe(false);
    expect(unbind).toHaveBeenCalledOnce();
  } finally { view.unmount(); }
});
