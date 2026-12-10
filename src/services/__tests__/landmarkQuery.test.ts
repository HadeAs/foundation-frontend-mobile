import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LandmarkPage from '../../pages/landmark-query/index.vue';
import { landmarkQueryApi as api, type Landmark } from '../landmarkQuery';

const hooks = vi.hoisted(() => ({ show: [] as (() => void)[], hide: [] as (() => void)[] }));
vi.mock('@dcloudio/uni-app', () => ({
  onShow: (fn: () => void) => hooks.show.push(fn), onHide: (fn: () => void) => hooks.hide.push(fn)
}));
const statuses = ['FREE', 'OCCUPIED', 'RESERVED', 'UNKNOWN'] as const;
const row = (n: number, floor = 1): Landmark => ({
  locationId: String(n), locationCode: 'LM-' + floor + '-' + n, locationName: '接驳位', floorNumber: floor, status: statuses[(n - 1) % 4]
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
  hooks.show.length = hooks.hide.length = 0;
  vi.spyOn(api, 'floors').mockImplementation(async floor => page([{ id: '9007199254741001', floorNumber: floor }]));
  vi.spyOn(api, 'areas').mockResolvedValue(page([]));
});
afterEach(() => vi.restoreAllMocks());

it('loads every page of the selected floor and area, groups by ID, and keeps unmatched floor rows', async () => {
  const rows = records(205);
  vi.mocked(api.areas).mockResolvedValue(page([{ areaCode: 'A', areaName: '装配区' }, { areaCode: 'B', areaName: '库房区' }]));
  const list = vi.spyOn(api, 'list').mockImplementation(async (_scope, _floor, n, area) => {
    const members = area === 'A' ? rows.slice(0, 103) : area === 'B' ? [rows[0], rows[103], row(999)] : rows;
    // Per-area responses identify membership; the status shown comes from the full-floor query.
    return page(area ? members.map(r => ({ ...r, status: 'UNKNOWN' as const })) : members, n);
  });
  const view = open();
  try {
    await flushPromises();
    expect(view.findAll('.floors button').map(b => b.text())).toEqual(['一楼', '二楼', '三楼', '四楼']);
    expect(view.get('.floors .selected').text()).toBe('一楼');
    expect(view.get('.total').text()).toBe('共 205 个');
    expect(view.findAll('.tile')).toHaveLength(205); expect(view.text()).not.toContain('加载更多');
    expect(view.get('.legend').text()).toContain('空闲占用预占未知');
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
