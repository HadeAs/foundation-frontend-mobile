import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { receivingApi as api, type ReceivingApplicationScan, type ReceivingApplicationConfirm, type ReceivingResult, type ReceivingOperationReceipt, type ReceivingRequest } from '../receiving';
import { ApiRequestError } from '../nariRequest';
import { useReceiving } from '../../composables/useReceiving';
import { usePendingReceiving } from '../../composables/usePendingReceiving';
import { pendingReceivingApi } from '../pendingReceiving';
import { DEFAULT_API_BASE_URL } from '../environment';
import { seedTestSession } from './helpers/authSession';

const snapshot = (type: 'BOX' | 'VEHICLE' = 'BOX'): ReceivingResult => {
  const object = { containerType: type, containerCode: type === 'BOX' ? 'BOX-1' : 'CAR-1', version: 3 };
  return { object, task: Object.assign({ taskId: '9007199254741001', taskNo: 'WL-1', version: 7, object,
    status: 'PENDING', statusName: '待接收', createdTime: '2026-10-12T01:00:00Z', eligibility: { allowed: true } },
    { totalBoxCount: type === 'BOX' ? 1 : 3, receivedBoxCount: 0 }),
    boxes: Array.from({ length: type === 'BOX' ? 1 : 3 }, (_, index) => ({ boxCode: 'BOX-' + (index + 1), version: 3, materialQuantity: 1,
      materials: [{ lineType: 'PANEL', panelCode: 'PANEL-' + (index + 1), orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 1 }] })),
    totalMaterialQuantity: type === 'BOX' ? 1 : 3 };
};
const noTask = (value: ReceivingResult): ReceivingResult => ({ object: value.object, boxes: [], totalMaterialQuantity: 0 });
function application(type: 'BOX' | 'VEHICLE' = 'BOX', applicationId = '9007199254741002') {
  const data = snapshot(type);
  const { taskId, taskNo, ...task } = data.task!;
  data.task = { ...task, applicationId, applicationNo: 'JK-0001' };
  return data;
}
const receipt = (input: ReceivingRequest, affectedCount = 1, version = input.version + 1): ReceivingOperationReceipt => ({
  requestId: input.requestId, ...(input.applicationId !== undefined ? { applicationId: input.applicationId } : { taskId: input.taskId }), object: input.object, version,
  affectedCount, processedTime: '2026-10-12T01:00:00Z'
});
beforeEach(() => {
  const storage = new Map<string, unknown>();
  vi.stubGlobal('uni', { getStorageSync: (key: string) => storage.get(key) ?? '', setStorageSync: (key: string, value: unknown) => storage.set(key, value) });
  seedTestSession();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function wholeApplication(): ReceivingApplicationScan {
  const statuses = ['RECEIVED', 'PENDING', 'PENDING', 'NOT_SHELVED'] as const;
  const boxes = statuses.map((status, index) => ({
    boxCode: 'BOX-' + (index + 1), warehouseRecordBoxId: '922337203685477570' + index, status, materialQuantity: 1,
    materials: [{ lineType: 'PANEL' as const, panelCode: 'PANEL-' + index, orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 1 }]
  }));
  return { scanCode: 'BOX-2', applicationId: '9007199254741002', version: 7, applicationNo: 'JK-1', boxes,
    pendingBoxDetailIds: [boxes[2].warehouseRecordBoxId, boxes[1].warehouseRecordBoxId], pendingBoxCount: 2,
    pendingMaterialQuantity: 2, totalBoxCount: 4, totalMaterialQuantity: 4, allowed: true };
}
function wholeReceipt(input: ReceivingApplicationConfirm): ReceivingOperationReceipt {
  return receipt({ ...input, object: { containerType: 'BOX', containerCode: input.scanCode } }, input.pendingBoxDetailIds.length);
}
describe('缴库接收按申请扫码', () => {
  it('展示全部固定明细，只提交一次原序待收 ID，接收后用本次请求询问解绑', async () => {
    const data = wholeApplication();
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const tasks = vi.spyOn(api, 'query');
    const single = vi.spyOn(api, 'confirm');
    const options = vi.spyOn(pendingReceivingApi, 'options');
    const live = vi.spyOn(api, 'getMaterials');
    const confirm = vi.spyOn(api, 'confirmApplication').mockImplementation(async input => wholeReceipt(input));
    const release = vi.spyOn(api, 'releaseVehicles').mockImplementation(async input => ({ ...input, vehicles: [] }));
    const flow = useReceiving();
    await flow.scan(' BOX-2 ', data.applicationId);
    expect(scan).toHaveBeenCalledWith('BOX-2', data.applicationId);
    expect(flow.application.value).toEqual(data);
    expect(flow.canClearWms.value).toBe(false);
    await flow.openMaterials('BOX-4'); await flow.submit();
    expect(flow.detail.value?.materials).toEqual(data.boxes[3].materials);
    expect(confirm).not.toHaveBeenCalled();
    flow.closeMaterials(); flow.remark.value = '  整单验收  ';
    flow.pause(); flow.resume();
    await Promise.all([flow.submit(), flow.submit()]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith({ applicationId: data.applicationId, version: 7, requestId: expect.any(String),
      scanCode: 'BOX-2', pendingBoxDetailIds: data.pendingBoxDetailIds, remark: '整单验收' });
    for (const spy of [tasks, options, live, single, release]) expect(spy).not.toHaveBeenCalled();
    expect(flow.application.value).toBeNull(); expect(flow.remark.value).toBe('');
    expect(flow.release.asking.value).toBe(true);
    await flow.release.confirm();
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ receivingRequestId: confirm.mock.calls[0][0].requestId }));
  });

  it('单箱也按申请接收，省略空备注，不要求有料车和申请单号', async () => {
    const data = wholeApplication();
    delete data.applicationNo;
    data.boxes = [data.boxes[1]];
    data.pendingBoxDetailIds = [data.boxes[0].warehouseRecordBoxId];
    data.pendingBoxCount = data.totalBoxCount = data.totalMaterialQuantity = data.pendingMaterialQuantity = 1;
    vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirmApplication').mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.submit();
    expect(confirm.mock.calls[0][0]).not.toHaveProperty('remark');
    expect(flow.notice.value?.text).toContain('共 1 箱');
  });

  it.each(['错单', '实扫箱不符', '已处理箱', '缺箱', '箱码重复', '明细重复', '范围缺失', '重复ID', '错误ID', '跨箱重复板件',
    '总量错', '待收数量错', '待收箱数错', '缺少明细', '状态错误'])('拒绝不完整的申请范围（%s），不降级逐箱提交', async fault => {
    const data = wholeApplication();
    const [first, second] = data.boxes;
    if (fault === '错单') data.applicationId = '9';
    if (fault === '实扫箱不符') data.scanCode = 'BOX-3';
    if (fault === '已处理箱') [first.boxCode, second.boxCode] = [second.boxCode, first.boxCode];
    if (fault === '缺箱') data.boxes.pop();
    if (fault === '箱码重复') first.boxCode = second.boxCode;
    if (fault === '明细重复') first.warehouseRecordBoxId = data.boxes[3].warehouseRecordBoxId;
    if (fault === '范围缺失') data.pendingBoxDetailIds.pop();
    if (fault === '重复ID') data.pendingBoxDetailIds[0] = data.pendingBoxDetailIds[1];
    if (fault === '错误ID') data.pendingBoxDetailIds[0] = first.warehouseRecordBoxId;
    if (fault === '跨箱重复板件') first.materials = second.materials;
    if (fault === '总量错') data.totalMaterialQuantity++;
    if (fault === '待收数量错') data.pendingMaterialQuantity++;
    if (fault === '待收箱数错') data.pendingBoxCount++;
    if (fault === '缺少明细') second.materials = [];
    if (fault === '状态错误') Object.assign(first, { status: 'OTHER' });
    vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const legacy = vi.spyOn(api, 'query'); const confirm = vi.spyOn(api, 'confirmApplication');
    const flow = useReceiving(); await flow.scan('BOX-2', '9007199254741002'); await flow.submit();
    expect(flow.canReceive.value).toBe(false); expect(flow.application.value).toBeNull();
    expect(flow.notice.value?.error).toBe(true);
    expect(legacy).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  });

  it('后端拒绝时允许查看全单，禁止提交', async () => {
    vi.spyOn(api, 'scanApplication').mockResolvedValue({ ...wholeApplication(), allowed: false, reason: '正在核对' });
    const flow = useReceiving(); await flow.scan('BOX-2');
    expect(flow.notice.value?.text).toBe('正在核对'); expect(flow.canReceive.value).toBe(false);
    await flow.openMaterials('BOX-1'); expect(flow.detail.value?.totalQuantity).toBe(1);
  });

  it.each([400, 409, 500, 503])('查询失败 %s 不走旧接口，冲突时提示选单', async status => {
    vi.spyOn(api, 'scanApplication').mockRejectedValue(new ApiRequestError('请核对', status));
    const legacy = vi.spyOn(api, 'query'); const flow = useReceiving();
    await flow.scan('BOX-2');
    expect(legacy).not.toHaveBeenCalled();
    expect(flow.unresolvedCode.value).toBe(status < 500 ? 'BOX-2' : '');
  });

  it('结果未明的整单重试明确冲突后不再重发，改为按原单查询', async () => {
    const data = wholeApplication();
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirmApplication').mockRejectedValueOnce(new ApiRequestError('请保留请求', 503))
      .mockRejectedValueOnce(new ApiRequestError('版本变化', 409));
    const flow = useReceiving();
    await flow.scan('BOX-2'); await flow.submit(); flow.dispose();
    const reopened = useReceiving();
    await reopened.submit(); await reopened.submit();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
    expect(reopened.pendingConfirmation.value).toBeNull();
    expect(reopened.recheck.value).toEqual({ scanCode: 'BOX-2', applicationId: data.applicationId });
    expect(scan).toHaveBeenCalledOnce();
    expect(useReceiving().pendingConfirmation.value).toBeNull();
  });

  it('404 后不使用旧接口确认仍可接收的申请箱', async () => {
    vi.spyOn(api, 'scanApplication').mockRejectedValue(new ApiRequestError('未找到申请', 404));
    vi.spyOn(api, 'query').mockResolvedValue(application());
    const old = vi.spyOn(api, 'confirm'); const flow = useReceiving();
    await flow.scan('BOX-1'); await flow.submit();
    expect(old).not.toHaveBeenCalled(); expect(flow.canReceive.value).toBe(false);
  });

  it.each([404, 409])('冲突或申请消失 %s 后清除旧请求，手动查询后再次确认才提交', async status => {
    const next = wholeApplication();
    next.version++; next.boxes[2].status = 'RECEIVED'; next.pendingBoxDetailIds.shift();
    next.pendingBoxCount = next.pendingMaterialQuantity = 1;
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValueOnce(wholeApplication()).mockResolvedValueOnce(next);
    const confirm = vi.spyOn(api, 'confirmApplication').mockRejectedValueOnce(new ApiRequestError('清单已变化', status))
      .mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.submit(); await flow.submit();
    expect(flow.pendingConfirmation.value).toBeNull(); expect(flow.canReceive.value).toBe(false);
    expect(flow.recheck.value).toEqual({ scanCode: 'BOX-2', applicationId: next.applicationId });
    expect(scan).toHaveBeenCalledOnce();
    await flow.scan('BOX-2', next.applicationId);
    expect(confirm).toHaveBeenCalledOnce(); await flow.submit();
    expect(confirm.mock.calls[1][0]).toMatchObject({ version: 8, pendingBoxDetailIds: next.pendingBoxDetailIds });
    expect(confirm.mock.calls[1][0].requestId).not.toBe(confirm.mock.calls[0][0].requestId);
  });

  it.each(['503', '断网', '少收', '错单', '错箱', '旧版本', '错误来源'])('结果待核实（%s）重进后保留整单原请求', async fault => {
    vi.spyOn(api, 'scanApplication').mockResolvedValue(wholeApplication());
    const confirm = vi.spyOn(api, 'confirmApplication').mockImplementationOnce(async input => {
      if (fault === '503') throw new ApiRequestError('待核实', 503);
      if (fault === '断网') throw new Error('网络异常');
      const response = wholeReceipt(input);
      if (fault === '少收') response.affectedCount--;
      if (fault === '错单') response.applicationId = '2';
      if (fault === '错箱') response.object.containerCode = 'BOX-9';
      if (fault === '旧版本') response.version--;
      if (fault === '错误来源') return { ...response, taskId: input.applicationId, applicationId: undefined };
      return response;
    }).mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving(); await flow.scan('BOX-2'); flow.remark.value = '备注'; await flow.submit();
    expect(flow.pendingConfirmation.value).not.toBeNull(); expect(flow.release.visible.value).toBe(false);
    flow.dispose();
    const reopened = useReceiving(); reopened.resume(); await reopened.scan('BOX-3');
    expect(confirm).toHaveBeenCalledOnce(); expect(reopened.disabled.value).toBe(true);
    await reopened.submit(); expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
    expect(reopened.pendingConfirmation.value).toBeNull(); expect(reopened.release.asking.value).toBe(true);
  });

  it('旧版逐箱待核实只重试已发请求，不补发其他箱', async () => {
    const input: ReceivingRequest = { requestId: '8ee95238-fba5-4a8b-8387-303162accef4', applicationId: '19', version: 2,
      object: { containerType: 'BOX', containerCode: 'BOX-2' } };
    uni.setStorageSync('foundation.receiving-confirm.real.' + DEFAULT_API_BASE_URL + '.admin',
      { input: { ...input, expectedCount: 1, batch: { position: 2, total: 3 } }, reason: '结果未知' });
    const old = vi.spyOn(api, 'confirm').mockImplementation(async body => receipt(body));
    const current = vi.spyOn(api, 'confirmApplication');
    const flow = useReceiving(); await flow.submit();
    expect(old.mock.calls).toEqual([[input]]); expect(current).not.toHaveBeenCalled();
    expect(flow.release.visible.value).toBe(false); expect(flow.notice.value?.text).toContain('请扫描剩余待收箱');
  });

  it('重扫用新范围替换，拒绝版本回退并丢弃清空后的迟到响应', async () => {
    const data = wholeApplication();
    vi.spyOn(api, 'scanApplication').mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, scanCode: 'BOX-3', version: 8 })
      .mockResolvedValue(data);
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.scan('BOX-3');
    expect(flow.application.value?.scanCode).toBe('BOX-3');
    await flow.scan('BOX-2'); expect(flow.application.value).toBeNull();
    const late = flow.scan('BOX-2'); flow.clear(); await late;
    expect(flow.notice.value).toBeNull(); expect(flow.application.value).toBeNull();
  });
});

describe('receiving 2026-10-12.1', () => {
  beforeEach(() => { vi.spyOn(api, 'scanApplication').mockRejectedValue(new ApiRequestError('未找到申请', 404)); });
  it.each([
    ['applicationId', 'NOT_SHELVED', 0], ['taskId', 'NOT_SHELVED', 0],
    ['applicationId', 'PROCESSED', 1], ['taskId', 'PROCESSED', 1]
  ] as const)('keeps closed receiving scopes visible without submitting again (%s, %s)', async (identity, status, receivedBoxCount) => {
    const data = identity === 'applicationId' ? application('VEHICLE') : snapshot('VEHICLE');
    const reason = '本次范围已处理完毕';
    Object.assign(data.task!, { status, statusName: status === 'PROCESSED' ? '已处理' : '不予上架',
      receivedBoxCount, eligibility: { allowed: false, reason } });
    vi.spyOn(api, 'query').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirm');
    const flow = useReceiving();
    await flow.scan('CAR-1', data.task!.applicationId);
    expect(flow.result.value?.task).toEqual(data.task);
    expect(flow.notice.value?.text).toBe(reason);
    expect(flow.canReceive.value).toBe(false);
    await flow.submit();
    expect(confirm).not.toHaveBeenCalled();
  });
  it('keeps a not-shelved box read-only when the optional denial reason is absent', async () => {
    const data = application();
    Object.assign(data.task!, { status: 'NOT_SHELVED', statusName: '不予上架', eligibility: { allowed: false } });
    vi.spyOn(api, 'query').mockResolvedValue(data);
    const flow = useReceiving();
    await flow.scan('BOX-1');
    expect(flow.result.value?.task?.statusName).toBe('不予上架');
    expect(flow.notice.value?.text).toBe('当前对象不可接收');
    expect(flow.canReceive.value).toBe(false);
  });
  it.each([
    ['NOT_SHELVED', 1, false], ['PROCESSED', 0, false], ['PROCESSED', 3, false],
    ['NOT_SHELVED', 0, true], ['PROCESSED', 1, true]
  ])('rejects contradictory closed progress or eligibility (%s, %s, %s)', async (status, receivedBoxCount, allowed) => {
    const data = application('VEHICLE');
    Object.assign(data.task!, { status, receivedBoxCount, eligibility: { allowed, reason: '已处理' } });
    vi.spyOn(api, 'query').mockResolvedValue(data);
    const flow = useReceiving();
    await flow.scan('CAR-1');
    expect(flow.result.value).toBeNull();
    expect(flow.canReceive.value).toBe(false);
  });
  it('shows the vehicle application in the list and receives the scanned vehicle directly', async () => {
    const type = 'VEHICLE';
    const data = snapshot(type);
    const { taskId, taskNo, eligibility, ...progress } = data.task!;
    const summary = { ...progress, applicationId: '9100000000000001', applicationNo: 'JK-0001' };
    data.task = { ...summary, eligibility, version: 12 };
    vi.spyOn(pendingReceivingApi, 'query').mockResolvedValue({ records: [summary], total: 1, size: 20, current: 1, pages: 1 });
    const query = vi.spyOn(api, 'query').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, summary.totalBoxCount));
    const list = usePendingReceiving();
    await list.query();
    expect(list.items.value).toEqual([summary]);
    const flow = useReceiving();
    await flow.scan(data.object.containerCode, list.items.value[0].applicationId);
    expect(query).toHaveBeenCalledWith(data.object.containerCode, { applicationId: summary.applicationId });
    expect(flow.canReceive.value).toBe(true);
    expect(flow.canClearWms.value).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    await flow.submit();
    expect(confirm).toHaveBeenCalledWith({ requestId: expect.any(String), applicationId: summary.applicationId, version: 12,
      object: { containerType: type, containerCode: data.object.containerCode } });
    expect(flow.notice.value?.error).toBe(false);
    expect(flow.pendingConfirmation.value).toBeNull();
  });
  it('accepts material lines without optional names and units', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot()); const flow = useReceiving(); await flow.scan('BOX-1');
    expect(flow.canReceive.value).toBe(true);
  });
  it('uses the application version even when the optional detail number is absent and container snapshots have different versions', async () => {
    const data = application('VEHICLE');
    delete data.task!.applicationNo;
    data.task!.object = { ...data.object, version: 2 };
    vi.spyOn(api, 'query').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, 3));
    const flow = useReceiving();
    await flow.scan('CAR-1'); await flow.submit();
    expect(confirm.mock.lastCall?.[0].version).toBe(7);
    expect(flow.pendingConfirmation.value).toBeNull();
  });
  it('requires explicit source selection after ambiguity and rejects a different source from the scoped lookup', async () => {
    const query = vi.spyOn(api, 'query').mockRejectedValueOnce(new ApiRequestError('请从清单选择原申请', 409))
      .mockResolvedValueOnce(application('VEHICLE', '2')).mockResolvedValueOnce(application('VEHICLE', '1'));
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, 3));
    const flow = useReceiving();
    await flow.scan('CAR-1');
    expect(flow.unresolvedCode.value).toBe('CAR-1');
    await flow.submit();
    await flow.scan('CAR-1', '1');
    expect(flow.canReceive.value).toBe(false);
    expect(flow.result.value).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    await flow.scan('CAR-1', '1');
    expect(query.mock.calls).toEqual([['CAR-1'], ['CAR-1', { applicationId: '1' }], ['CAR-1', { applicationId: '1' }]]);
    await flow.submit();
    expect(confirm.mock.calls[0][0]).not.toHaveProperty('taskId');
  });
  it('does not reopen a declined release when the original receiving reply arrives after a successful replay', async () => {
    const box = application('VEHICLE');
    vi.spyOn(api, 'query').mockResolvedValue(box);
    let complete!: () => void;
    const firstResponse = new Promise<void>(resolve => { complete = resolve; });
    vi.spyOn(api, 'confirm').mockImplementationOnce(async input => { await firstResponse; return receipt(input, 3); })
      .mockImplementationOnce(async input => receipt(input, 3));
    const first = useReceiving(); await first.scan('CAR-1');
    const inFlight = first.submit(); first.pause();
    const reopened = useReceiving(); await reopened.submit();
    expect(reopened.release.asking.value).toBe(true); reopened.release.close();
    complete(); await inFlight;
    expect(useReceiving().release.visible.value).toBe(false);
  });
  it('only permits car confirmation for the original vehicle and honors the latest eligibility', async () => {
    const wrongCar = application('VEHICLE');
    wrongCar.task!.object = application('BOX').object;
    const blocked = application();
    blocked.task!.eligibility = { allowed: false, reason: '申请箱内容已变更' };
    vi.spyOn(api, 'query').mockResolvedValueOnce(wrongCar).mockResolvedValueOnce(blocked);
    const confirm = vi.spyOn(api, 'confirm');
    const clear = vi.spyOn(api, 'clearWms');
    const flow = useReceiving();
    await flow.scan('CAR-1'); await flow.submit();
    expect(flow.notice.value?.text).toContain('BOX-1');
    await flow.scan('BOX-1', blocked.task!.applicationId); await flow.submit();
    expect(flow.notice.value?.text).toBe('申请箱内容已变更');
    flow.askClearWms(); await flow.submit(true);
    expect(confirm).not.toHaveBeenCalled(); expect(clear).not.toHaveBeenCalled();
  });
  it('keeps the direct request through a transport receipt with the same numeric ID and manually replays after reopening', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(application('VEHICLE'));
    const confirm = vi.spyOn(api, 'confirm')
      .mockImplementationOnce(async input => ({ requestId: input.requestId, taskId: input.applicationId!, object: input.object,
        affectedCount: 3, version: input.version + 1, processedTime: '2026-11-19T01:00:00Z' }))
      .mockImplementationOnce(async input => receipt(input, 3));
    const flow = useReceiving();
    await flow.scan('CAR-1'); await flow.submit();
    expect(flow.pendingConfirmation.value).not.toBeNull();
    flow.pause();
    const reopened = useReceiving(); reopened.resume();
    expect(reopened.canClearWms.value).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    await reopened.submit();
    expect(confirm.mock.calls[1][0]).toEqual(confirm.mock.calls[0][0]);
    expect(reopened.pendingConfirmation.value).toBeNull();
  });
  it('submits the scanned object identity, not just the shared transport task ID', async () => {
    const value = snapshot(); value.boxes[0].materials[0].materialName = '板件'; value.boxes[0].materials[0].unit = '件';
    vi.spyOn(api, 'query').mockResolvedValue(value);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => Object.assign({ requestId: input.requestId,
      affectedCount: 1, processedTime: '2026-10-12T01:00:00Z' },
      { taskId: value.task!.taskId!, object: { containerType: 'BOX' as const, containerCode: 'BOX-1' }, version: 8 }));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit();
    expect(confirm).toHaveBeenCalledWith({ requestId: expect.any(String), taskId: value.task!.taskId!, version: 7,
      object: { containerType: 'BOX', containerCode: 'BOX-1' } });
  });
  it('does not treat a receipt without the latest transport version as final success', async () => {
    const value = snapshot(); value.boxes[0].materials[0].materialName = '板件'; value.boxes[0].materials[0].unit = '件';
    vi.spyOn(api, 'query').mockResolvedValue(value);
    vi.spyOn(api, 'confirm').mockImplementation(async input => ({ requestId: input.requestId,
      affectedCount: 1, processedTime: '2026-10-12T01:00:00Z' } as ReceivingOperationReceipt));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit(); expect(flow.result.value).not.toBeNull();
    expect(flow.notice.value?.error).toBe(true);
  });
  it('confirms only the scanned box in a three-box transport using the task version', async () => {
    const value = snapshot(); value.task!.totalBoxCount = 3;
    vi.spyOn(api, 'query').mockResolvedValue(value);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '  单箱验收  '; await flow.submit();
    expect(confirm.mock.lastCall?.[0]).toMatchObject({ version: 7, object: { containerType: 'BOX', containerCode: 'BOX-1' }, remark: '单箱验收' });
    expect(flow.result.value).toBeNull(); expect(flow.remark.value).toBe('');
  });
  it('confirms only the remaining boxes of a partial transport with a receipt without operationNo', async () => {
    const value = snapshot('VEHICLE'); Object.assign(value.task!, { status: 'PARTIAL', statusName: '部分接收', receivedBoxCount: 1 });
    vi.spyOn(api, 'query').mockResolvedValue(value);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, 2));
    const flow = useReceiving(); await flow.scan('CAR-1'); await flow.submit();
    expect(confirm.mock.lastCall?.[0].object).toEqual({ containerType: 'VEHICLE', containerCode: 'CAR-1' });
    expect(flow.result.value).toBeNull(); expect(flow.notice.value?.error).toBe(false);
  });
  it.each(['task', 'object', 'version', 'count'])('preserves the scope and reuses the original request on an inconsistent %s receipt', async field => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => {
      const data = receipt(input);
      if (field === 'task') data.taskId = '2';
      if (field === 'object') data.object = { containerType: 'VEHICLE', containerCode: 'CAR-1' };
      if (field === 'version') data.version = input.version;
      if (field === 'count') data.affectedCount = 2;
      return data;
    });
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '验收备注'; await flow.submit();
    expect(flow.result.value).not.toBeNull(); expect(flow.remark.value).toBe('验收备注'); expect(flow.notice.value?.error).toBe(true);
    const first = confirm.mock.lastCall?.[0]; await flow.submit(); expect(confirm.mock.lastCall?.[0]).toEqual(first);
  });
  it('prioritizes new tasks, otherwise re-queries the known scope and uses its latest task version for cleanup', async () => {
    const value = snapshot();
    const completed = snapshot(); Object.assign(completed.task!, { version: 8, status: 'RECEIVED', statusName: '已接收', receivedBoxCount: 1, eligibility: { allowed: false, reason: '该箱已接收' } });
    const query = vi.spyOn(api, 'query').mockResolvedValueOnce(value).mockResolvedValueOnce(noTask(value)).mockResolvedValueOnce(completed).mockResolvedValueOnce(completed);
    vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const cleanup = vi.spyOn(api, 'clearWms').mockImplementation(async input => ({ requestId: input.requestId, affectedCount: 0, processedTime: '2026-10-12T01:00:00Z' }));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit(); flow.release.close(); await flow.scan('BOX-1');
    expect(query.mock.calls.slice(1)).toEqual([['BOX-1'], ['BOX-1', value.task!.taskId]]);
    expect(flow.canReceive.value).toBe(false); expect(flow.canClearWms.value).toBe(true);
    flow.remark.value = '不应写入清理请求'; flow.askClearWms(); await flow.submit(true);
    expect(cleanup.mock.lastCall?.[0]).toEqual({ requestId: expect.any(String), taskId: value.task!.taskId!, version: 8, object: { containerType: 'BOX', containerCode: 'BOX-1' } });
    expect(query.mock.lastCall).toEqual(['BOX-1', value.task!.taskId]);
    expect(flow.result.value).toBeNull();
    const newer = snapshot(); Object.assign(newer.task!, { taskId: '9007199254741002', version: 1 });
    query.mockResolvedValueOnce(newer); await flow.scan('BOX-1');
    expect(query).toHaveBeenCalledTimes(5); expect(flow.result.value?.task?.taskId).toBe(newer.task!.taskId);
    expect(flow.canReceive.value).toBe(true);
  });
  it.each(['wrong task', 'stale version'])('refuses a known-scope response with %s after successful receiving', async fault => {
    const value = snapshot(); const recovered = snapshot();
    recovered.task!.version = 8;
    if (fault === 'wrong task') recovered.task!.taskId = '2';
    if (fault === 'stale version') recovered.task!.version = 7;
    vi.spyOn(api, 'query').mockResolvedValueOnce(value).mockResolvedValueOnce(noTask(value)).mockResolvedValueOnce(recovered);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit(); flow.release.close(); await flow.scan('BOX-1');
    expect(flow.result.value).toBeNull(); expect(flow.notice.value?.error).toBe(true); await flow.submit();
    expect(confirm).toHaveBeenCalledOnce();
  });
  it('accepts WMS cleanup without operationNo and refreshes task versions instead of inferring receiving progress', async () => {
    const first = snapshot(); const refreshed = snapshot(); refreshed.task!.version = 12;
    vi.spyOn(api, 'query').mockResolvedValueOnce(first).mockResolvedValue(refreshed);
    vi.spyOn(api, 'clearWms').mockImplementation(async input => ({ requestId: input.requestId, affectedCount: 0, processedTime: '2026-10-12T01:00:00Z' }));
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true);
    expect(flow.result.value).toBeNull(); await flow.scan('BOX-1'); await flow.submit();
    expect(confirm.mock.lastCall?.[0].version).toBe(12);
  });
  it('keeps WMS cleanup independent of receiving eligibility and remarks', async () => {
    const value = snapshot(); value.task!.eligibility = { allowed: false, reason: '当前不允许接收' };
    vi.spyOn(api, 'query').mockResolvedValue(value);
    const confirm = vi.spyOn(api, 'confirm');
    const cleanup = vi.spyOn(api, 'clearWms').mockImplementation(async input => ({ requestId: input.requestId, affectedCount: 9, processedTime: '2026-10-12T01:00:00Z' }));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '备注'; await flow.submit();
    expect(confirm).not.toHaveBeenCalled(); expect(flow.canClearWms.value).toBe(true);
    flow.askClearWms(); expect(flow.notice.value).toBeNull(); await flow.submit(true);
    expect(cleanup.mock.lastCall?.[0]).not.toHaveProperty('remark'); expect(flow.result.value).toBeNull();
  });
  it('accepts at most 500 trimmed remark characters and omits an empty optional remark', async () => {
    const query = vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '字'.repeat(501);
    expect(flow.canReceive.value).toBe(false); await flow.submit(); expect(confirm).not.toHaveBeenCalled();
    flow.remark.value = '字'.repeat(500); expect(flow.canReceive.value).toBe(true); await flow.submit();
    expect(confirm.mock.lastCall?.[0].remark).toHaveLength(500); flow.release.close();
    const next = snapshot(); next.task!.version = 9; query.mockResolvedValue(next);
    await flow.scan('BOX-1'); flow.remark.value = '  '; await flow.submit(); expect(confirm.mock.lastCall?.[0]).not.toHaveProperty('remark');
  });
  it.each([408, 409, 503, undefined])('preserves unchanged receiving requests for manual retry after status %s', async status => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const confirm = vi.spyOn(api, 'confirm').mockRejectedValue(status ? new ApiRequestError('结果未知', status) : new Error('网络异常'));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '备注'; await flow.submit();
    const first = confirm.mock.lastCall?.[0]; expect(flow.result.value).not.toBeNull(); expect(flow.remark.value).toBe('备注');
    expect(confirm).toHaveBeenCalledOnce(); await flow.submit(); expect(confirm.mock.lastCall?.[0]).toEqual(first);
    flow.remark.value = '修改备注'; await flow.submit(); expect(confirm.mock.lastCall?.[0]).toEqual(first);
  });
  it('keeps the same confirmation through 503, page reopen and 409, then accepts its completed vehicle receipt', async () => {
    const value = snapshot('VEHICLE');
    Object.assign(value.task!, { status: 'PARTIAL', statusName: '部分接收', receivedBoxCount: 1 });
    const query = vi.spyOn(api, 'query').mockResolvedValue(value);
    const confirm = vi.spyOn(api, 'confirm')
      .mockRejectedValueOnce(new ApiRequestError('WMS 写入失败，请重试原请求', 503))
      .mockRejectedValueOnce(new ApiRequestError('接收结果待核查', 409))
      .mockImplementationOnce(async input => receipt(input, 2));
    const flow = useReceiving();
    await flow.scan('CAR-1');
    flow.remark.value = '剩余两箱';
    await flow.submit();
    const first = confirm.mock.calls[0][0];
    flow.pause();

    const reopened = useReceiving();
    reopened.resume();
    expect(reopened.canReceive.value).toBe(true);
    expect(reopened.canClearWms.value).toBe(false);
    await reopened.scan('BOX-1');
    expect(query).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    await reopened.submit();
    expect(confirm.mock.calls[1][0]).toEqual(first);
    expect(reopened.notice.value?.text).toBe('接收结果待核查');
    await reopened.submit();
    expect(confirm.mock.calls[2][0]).toEqual(first);
    expect(reopened.notice.value).toEqual({ text: '接收完成，当前接收流程已结束', error: false });
    expect(reopened.canReceive.value).toBe(false);
  });
  it('requires confirmation again and retries a network-unknown cleanup with the same UUID', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const cleanup = vi.spyOn(api, 'clearWms').mockRejectedValue(new Error('网络异常'));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.askClearWms(); await flow.submit(true);
    const first = cleanup.mock.lastCall?.[0]; expect(flow.confirmingClear.value).toBe(false); expect(flow.result.value).not.toBeNull();
    flow.cancelClearWms(); flow.askClearWms(); await flow.submit(true); expect(cleanup.mock.lastCall?.[0]).toEqual(first);
  });
  it('uses a fresh UUID on a new manual attempt after a definite first rejection', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const confirm = vi.spyOn(api, 'confirm').mockRejectedValue(new ApiRequestError('明确拒绝', 400));
    const flow = useReceiving(); await flow.scan('BOX-1'); await flow.submit(); const first = confirm.mock.lastCall?.[0];
    await flow.submit(); expect(confirm.mock.lastCall?.[0].requestId).not.toBe(first?.requestId);
  });
  it.each(['counts', 'truncated', 'duplicate panel', 'panel quantity', 'batch'])('rejects malformed complete scope: %s', async fault => {
    const value = snapshot('VEHICLE');
    if (fault === 'counts') value.task!.receivedBoxCount = 4;
    if (fault === 'truncated') { value.boxes.pop(); value.totalMaterialQuantity = 2; }
    if (fault === 'duplicate panel') value.boxes[1].materials[0].panelCode = value.boxes[0].materials[0].panelCode;
    if (fault === 'panel quantity') { value.boxes[0].materials[0].quantity = 2; value.boxes[0].materialQuantity = 2; value.totalMaterialQuantity = 4; }
    if (fault === 'batch') Object.assign(value.boxes[0].materials[0], { materialBatch: 123 });
    vi.spyOn(api, 'query').mockResolvedValue(value); const flow = useReceiving(); await flow.scan('CAR-1');
    expect(flow.result.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
  });
  it('accepts quantity lines with optional display fields and does not infer physical emptiness from zero bindings', async () => {
    const value = snapshot(); value.boxes[0] = { boxCode: 'BOX-1', version: 3, materialQuantity: 5,
      materials: [{ lineType: 'QUANTITY', orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 5, materialBatch: '000031' }] }; value.totalMaterialQuantity = 5;
    const empty = snapshot(); empty.boxes[0].materials = []; empty.boxes[0].materialQuantity = 0; empty.totalMaterialQuantity = 0;
    empty.object.runtimeUsage = 'FIXTURE'; empty.object.contentState = 'UNKNOWN';
    vi.spyOn(api, 'query').mockResolvedValueOnce(value).mockResolvedValueOnce(empty);
    const flow = useReceiving(); await flow.scan('BOX-1'); expect(flow.materials.value[0].materialBatch).toBe('000031');
    await flow.scan('BOX-1'); expect(flow.result.value?.object.contentState).toBe('UNKNOWN'); expect(flow.canReceive.value).toBe(true);
  });
  it('treats context-specific material details as read-only without replacing the task version', async () => {
    const value = snapshot('VEHICLE'); vi.spyOn(api, 'query').mockResolvedValue(value);
    vi.spyOn(api, 'getMaterials').mockResolvedValue({ box: { containerType: 'BOX', containerCode: 'BOX-1', version: 99 },
      sourceSystem: 'WMS', materials: value.boxes[0].materials, totalQuantity: 1 });
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, 3));
    const flow = useReceiving(); await flow.scan('CAR-1'); await flow.openMaterials('BOX-1'); await flow.submit();
    expect(flow.detail.value?.box.version).toBe(99); expect(confirm).not.toHaveBeenCalled();
    flow.closeMaterials(); await flow.submit(); expect(confirm.mock.lastCall?.[0].version).toBe(7);
  });
  it('drops late known-scope responses on exit and starts the next view without old notes', async () => {
    const value = snapshot(); let resolve!: (data: ReceivingResult) => void;
    const query = vi.spyOn(api, 'query').mockResolvedValueOnce(value).mockResolvedValueOnce(noTask(value))
      .mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValueOnce(value);
    const confirm = vi.spyOn(api, 'confirm'); let flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '旧备注';
    const pending = flow.scan('BOX-1'); await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3));
    flow.dispose(); await flow.scan('BOX-1'); expect(query).toHaveBeenCalledTimes(3); expect(flow.remark.value).toBe('');
    resolve(value); await pending; expect(flow.result.value).toBeNull(); expect(flow.notice.value).toBeNull();
    flow = useReceiving(); flow.resume(); await flow.scan('BOX-1'); expect(flow.result.value).toEqual(value); expect(confirm).not.toHaveBeenCalled();
  });
  it('retains the receipt scope and unsent remark, and submits only after manual confirmation on wake', async () => {
    const query = vi.spyOn(api, 'query').mockResolvedValue(snapshot());
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input));
    const flow = useReceiving(); await flow.scan('BOX-1'); flow.remark.value = '送到一楼';
    flow.pause(); await flow.submit(); flow.resume();
    expect(query).toHaveBeenCalledOnce(); expect(confirm).not.toHaveBeenCalled();
    expect(flow.remark.value).toBe('送到一楼'); expect(flow.canReceive.value).toBe(true);
    await flow.submit();
    expect(confirm.mock.calls[0][0]).toMatchObject({ remark: '送到一楼', version: 7, object: { containerCode: 'BOX-1' } });
  });
  it('settles a receiving receipt during sleep and keeps the release question on wake', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot()); let resolve!: (data: ReceivingOperationReceipt) => void;
    const confirm = vi.spyOn(api, 'confirm').mockReturnValue(new Promise(done => { resolve = done; }));
    const flow = useReceiving(); await flow.scan('BOX-1'); const pending = flow.submit(); const input = confirm.mock.lastCall![0];
    flow.pause(); resolve(receipt(input)); await pending; flow.resume();
    expect(flow.result.value).toBeNull(); expect(flow.notice.value?.text).toContain('接收完成'); expect(flow.release.asking.value).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
  });
});
