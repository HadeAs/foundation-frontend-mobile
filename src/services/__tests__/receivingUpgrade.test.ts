import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { receivingApi as api, type ReceivingApplicationScan, type ReceivingResult, type ReceivingOperationReceipt, type ReceivingRequest } from '../receiving';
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
  const boxes = data.boxes.map((box, i) => ({ ...box, status: 'PENDING' as const, warehouseRecordBoxId: String(i + 1) }));
  return { ...data, task: { ...task, applicationId, applicationNo: 'JK-0001' }, boxes,
    pendingBoxCount: boxes.length, pendingMaterialQuantity: data.totalMaterialQuantity, pendingBoxDetailIds: boxes.map(box => box.warehouseRecordBoxId) };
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
function wholeApplication() {
  const statuses = ['RECEIVED', 'PENDING', 'PENDING', 'NOT_SHELVED'] as const;
  const boxes = statuses.map((status, index) => ({
    boxCode: 'BOX-' + (index + 1), version: 3, warehouseRecordBoxId: '922337203685477570' + index, status, materialQuantity: 1,
    materials: [{ lineType: 'PANEL' as const, panelCode: 'PANEL-' + index, orderNo: 'SO-1', materialCode: 'MAT-1', quantity: 1 }]
  }));
  const base = application('VEHICLE');
  return { object: { containerType: 'BOX' as const, containerCode: 'BOX-2', version: 8 },
    task: { ...base.task, totalBoxCount: 4, status: 'PARTIAL', receivedBoxCount: 1 }, boxes,
    pendingBoxDetailIds: [boxes[2].warehouseRecordBoxId, boxes[1].warehouseRecordBoxId], pendingBoxCount: 2,
    pendingMaterialQuantity: 2, totalMaterialQuantity: 4 };
}
function wholeReceipt(input: ReceivingRequest): ReceivingOperationReceipt {
  return receipt(input, input.pendingBoxDetailIds!.length);
}
function emptyApplication(code: string): ReceivingApplicationScan {
  return { object: { containerType: code.startsWith('CAR') ? 'VEHICLE' : 'BOX', containerCode: code, version: 3 },
    boxes: [], totalMaterialQuantity: 0 };
}
describe('缴库接收按申请扫码', () => {
  it('展示全部固定明细，只提交一次原序待收 ID，接收后用本次请求询问解绑', async () => {
    const data = wholeApplication();
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const tasks = vi.spyOn(api, 'query');
    const options = vi.spyOn(pendingReceivingApi, 'options');
    const live = vi.spyOn(api, 'getMaterials');
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => wholeReceipt(input));
    const release = vi.spyOn(api, 'releaseVehicles').mockImplementation(async input => ({ ...input, vehicles: [] }));
    const flow = useReceiving();
    await flow.scan(' BOX-2 ', data.task.applicationId);
    expect(scan).toHaveBeenCalledWith('BOX-2', data.task.applicationId);
    expect(flow.application.value).toEqual(data);
    expect(flow.canClearWms.value).toBe(false);
    await flow.openMaterials('BOX-4'); await flow.submit();
    expect(flow.detail.value?.materials).toEqual(data.boxes[3].materials);
    expect(confirm).not.toHaveBeenCalled();
    flow.closeMaterials(); flow.remark.value = '  整单验收  ';
    flow.pause(); flow.resume();
    await Promise.all([flow.submit(), flow.submit()]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith({ applicationId: data.task.applicationId, version: 7, requestId: expect.any(String),
      object: { containerType: 'BOX', containerCode: 'BOX-2' }, pendingBoxDetailIds: data.pendingBoxDetailIds, remark: '整单验收' });
    for (const spy of [tasks, options, live, release]) expect(spy).not.toHaveBeenCalled();
    expect(flow.application.value).toBeNull(); expect(flow.remark.value).toBe('');
    expect(flow.release.asking.value).toBe(true);
    await flow.release.confirm();
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ receivingRequestId: confirm.mock.calls[0][0].requestId }));
  });

  it('单箱也按申请接收，省略空备注，不要求有料车和申请单号', async () => {
    const data = wholeApplication();
    Reflect.deleteProperty(data.task, 'applicationNo');
    Object.assign(data.task, { status: 'PENDING', receivedBoxCount: 0, object: data.object });
    data.boxes = [data.boxes[1]];
    data.pendingBoxDetailIds = [data.boxes[0].warehouseRecordBoxId];
    data.pendingBoxCount = data.task.totalBoxCount = data.totalMaterialQuantity = data.pendingMaterialQuantity = 1;
    vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.submit();
    expect(confirm.mock.calls[0][0]).not.toHaveProperty('remark');
    expect(flow.notice.value?.text).toContain('共 1 箱');
  });

  it.each(['错单', '实扫箱不符', '已处理箱', '缺箱', '箱码重复', '明细重复', '范围缺失', '重复ID', '错误ID', '跨箱重复板件',
    '总量错', '待收数量错', '待收箱数错', '缺少明细', '状态错误'])('拒绝不完整的申请范围（%s），不降级逐箱提交', async fault => {
    const data = wholeApplication();
    const [first, second] = data.boxes;
    if (fault === '错单') data.task.applicationId = '9';
    if (fault === '实扫箱不符') data.object.containerCode = 'BOX-3';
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
    const legacy = vi.spyOn(api, 'query'); const confirm = vi.spyOn(api, 'confirm');
    const flow = useReceiving(); await flow.scan('BOX-2', '9007199254741002'); await flow.submit();
    expect(flow.canReceive.value).toBe(false); expect(flow.application.value).toBeNull();
    expect(flow.notice.value?.error).toBe(true);
    expect(legacy).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  });

  it('后端拒绝时允许查看全单，禁止提交', async () => {
    const data = wholeApplication();
    data.task.eligibility = { allowed: false, reason: '正在核对' };
    vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const flow = useReceiving(); await flow.scan('BOX-2');
    expect(flow.notice.value?.text).toBe('正在核对'); expect(flow.canReceive.value).toBe(false);
    await flow.openMaterials('BOX-1'); expect(flow.detail.value?.totalQuantity).toBe(1);
  });

  it.each([400, 409, 500, 503])('查询失败 %s 不走旧接口，不猜测候选申请', async status => {
    vi.spyOn(api, 'scanApplication').mockRejectedValue(new ApiRequestError('请核对', status));
    const legacy = vi.spyOn(api, 'query'); const flow = useReceiving();
    await flow.scan('BOX-2');
    expect(legacy).not.toHaveBeenCalled();
    expect(flow.selection.value).toBeNull(); expect(flow.notice.value?.text).toBe('请核对');
  });

  it('结果未明后重试遇到 409，重新查询不会清掉原请求或重发', async () => {
    const data = wholeApplication();
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValue(data);
    const confirm = vi.spyOn(api, 'confirm').mockRejectedValueOnce(new ApiRequestError('请保留请求', 503))
      .mockRejectedValueOnce(new ApiRequestError('业务保护中', 409));
    const flow = useReceiving();
    await flow.scan('BOX-2'); await flow.submit(); flow.dispose();
    const reopened = useReceiving();
    await reopened.submit();
    expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
    const review = useReceiving();
    await review.checkPending();
    expect(scan).toHaveBeenLastCalledWith('BOX-2', data.task.applicationId);
    expect(review.review.value?.summary).toContain('待接收 2 箱');
    review.closeReview();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(useReceiving().pendingConfirmation.value?.input.requestId).toBe(confirm.mock.calls[0][0].requestId);
  });

  it('升级前独立接口的整单待核实记录不能跨接口重放', async () => {
    const input = { requestId: '8ee95238-fba5-4a8b-8387-303162accef4', applicationId: '19', version: 2,
      object: { containerType: 'BOX', containerCode: 'BOX-2' }, pendingBoxDetailIds: ['101'], expectedCount: 1 };
    uni.setStorageSync('foundation.receiving-confirm.real.' + DEFAULT_API_BASE_URL + '.admin', { input, reason: '结果未知' });
    const confirm = vi.spyOn(api, 'confirm');
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValue(emptyApplication('BOX-2'));
    const flow = useReceiving(); await flow.submit();
    expect(flow.retiredRequest.value).toBe(true); expect(flow.canReceive.value).toBe(false);
    await flow.checkPending(); expect(scan).toHaveBeenCalledWith('BOX-2', '19');
    expect(flow.pendingConfirmation.value?.input).toEqual(input); expect(confirm).not.toHaveBeenCalled();
  });

  it('无申请才可查询历史运输，禁止按旧申请范围提交，指定申请不存在时不回退', async () => {
    vi.spyOn(api, 'scanApplication').mockResolvedValue(emptyApplication('BOX-1'));
    const legacy = vi.spyOn(api, 'query').mockResolvedValue(application());
    const confirm = vi.spyOn(api, 'confirm'); const flow = useReceiving();
    await flow.scan('BOX-1', '123'); expect(legacy).not.toHaveBeenCalled();
    await flow.scan('BOX-1'); await flow.submit();
    expect(legacy).toHaveBeenCalledOnce(); expect(confirm).not.toHaveBeenCalled(); expect(flow.canReceive.value).toBe(false);
  });

  it('409 重查不会放开新写入，人工核实结束后重扫才可使用新范围', async () => {
    const next = wholeApplication();
    next.task.version++; next.task.receivedBoxCount++; next.boxes[2].status = 'RECEIVED'; next.pendingBoxDetailIds.shift();
    next.pendingBoxCount = next.pendingMaterialQuantity = 1;
    const scan = vi.spyOn(api, 'scanApplication').mockResolvedValueOnce(wholeApplication()).mockResolvedValue(next);
    const confirm = vi.spyOn(api, 'confirm').mockRejectedValueOnce(new ApiRequestError('清单已变化', 409))
      .mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.submit();
    expect(flow.pendingConfirmation.value).not.toBeNull(); expect(scan).toHaveBeenCalledOnce();
    await flow.checkPending(); await flow.submit();
    expect(flow.review.value?.summary).toContain('待接收 1 箱');
    flow.acknowledgeReview(); expect(flow.canReceive.value).toBe(false);
    scan.mockResolvedValueOnce(wholeApplication());
    await flow.scan('BOX-2');
    expect(flow.canReceive.value).toBe(false);
    expect(flow.notice.value?.text).toContain('版本已过期');
    await flow.scan('BOX-2', next.task.applicationId);
    expect(confirm).toHaveBeenCalledOnce(); await flow.submit();
    expect(confirm.mock.calls[1][0]).toMatchObject({ version: 8, pendingBoxDetailIds: next.pendingBoxDetailIds });
    expect(confirm.mock.calls[1][0].requestId).not.toBe(confirm.mock.calls[0][0].requestId);
  });

  it.each(['503', '断网', '少收', '错单', '错箱', '旧版本', '错误来源'])('结果待核实（%s）重进后保留整单原请求', async fault => {
    vi.spyOn(api, 'scanApplication').mockResolvedValue(wholeApplication());
    const confirm = vi.spyOn(api, 'confirm').mockImplementationOnce(async input => {
      if (fault === '503') throw new ApiRequestError('待核实', 503);
      if (fault === '断网') throw new Error('网络异常');
      const response = wholeReceipt(input);
      if (fault === '少收') response.affectedCount--;
      if (fault === '错单') response.applicationId = '2';
      if (fault === '错箱') response.object = { ...response.object, containerCode: 'BOX-9' };
      if (fault === '旧版本') response.version--;
      if (fault === '错误来源') return { ...response, taskId: input.applicationId!, applicationId: undefined };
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
    const flow = useReceiving(); await flow.submit();
    expect(old.mock.calls).toEqual([[input]]);
    expect(flow.release.visible.value).toBe(false); expect(flow.notice.value?.text).toContain('请扫描剩余待收箱');
  });

  it('重扫用新范围替换，拒绝版本回退并丢弃清空后的迟到响应', async () => {
    const data = wholeApplication();
    vi.spyOn(api, 'scanApplication').mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, object: { ...data.object, containerCode: 'BOX-3' }, task: { ...data.task, version: 8 } })
      .mockResolvedValue(data);
    const flow = useReceiving(); await flow.scan('BOX-2'); await flow.scan('BOX-3');
    expect(flow.application.value?.object.containerCode).toBe('BOX-3');
    await flow.scan('BOX-2'); expect(flow.application.value).toBeNull();
    const late = flow.scan('BOX-2'); flow.clear(); await late;
    expect(flow.notice.value).toBeNull(); expect(flow.application.value).toBeNull();
  });
});

describe('receiving 2026-10-12.1', () => {
  beforeEach(() => { vi.spyOn(api, 'scanApplication').mockImplementation(async code => emptyApplication(code)); });
  it.each(['NOT_SHELVED', 'PROCESSED'] as const)('申请和运输的已结束范围保持只读 %s', async status => {
    const reason = '本次范围已处理完毕';
    const receivedBoxCount = status === 'NOT_SHELVED' ? 0 : 1;
    const data = application('VEHICLE');
    const task = { ...data.task, status, statusName: '已处理', receivedBoxCount, eligibility: { allowed: false, reason } };
    const closed: ReceivingApplicationScan = { ...data, task, pendingBoxCount: 0, pendingMaterialQuantity: 0, pendingBoxDetailIds: [],
      boxes: data.boxes.map((box, i) => ({ ...box, status: i < receivedBoxCount ? 'RECEIVED' : 'NOT_SHELVED' })) };
    vi.mocked(api.scanApplication).mockResolvedValueOnce(closed);
    const legacy = snapshot('VEHICLE');
    Object.assign(legacy.task!, { status, receivedBoxCount, eligibility: { allowed: false, reason } });
    vi.spyOn(api, 'query').mockResolvedValue(legacy);
    const confirm = vi.spyOn(api, 'confirm');
    const flow = useReceiving();
    await flow.scan('CAR-1', data.task.applicationId); await flow.submit();
    expect(flow.application.value?.task.status).toBe(status); expect(flow.canReceive.value).toBe(false);
    await flow.scan('CAR-1'); await flow.submit();
    expect(flow.result.value?.task?.status).toBe(status);
    expect(flow.notice.value?.text).toBe(reason); expect(confirm).not.toHaveBeenCalled();
  });
  it('keeps a not-shelved box read-only when the optional denial reason is absent', async () => {
    const data = application();
    Object.assign(data.task, { status: 'NOT_SHELVED', statusName: '不予上架', eligibility: { allowed: false } });
    vi.mocked(api.scanApplication).mockResolvedValueOnce({ ...data, pendingBoxCount: 0, pendingMaterialQuantity: 0,
      pendingBoxDetailIds: [], boxes: [{ ...data.boxes[0], status: 'NOT_SHELVED' }] });
    const flow = useReceiving(); await flow.scan('BOX-1');
    expect(flow.application.value?.task.statusName).toBe('不予上架');
    expect(flow.notice.value?.text).toBe('当前申请不可接收'); expect(flow.canReceive.value).toBe(false);
  });
  it.each([
    ['NOT_SHELVED', 1, false], ['PROCESSED', 0, false], ['PROCESSED', 3, false],
    ['NOT_SHELVED', 0, true], ['PROCESSED', 1, true]
  ])('rejects contradictory closed progress or eligibility (%s, %s, %s)', async (status, receivedBoxCount, allowed) => {
    const data = application('VEHICLE');
    Object.assign(data.task, { status, receivedBoxCount, eligibility: { allowed, reason: '已处理' } });
    vi.mocked(api.scanApplication).mockResolvedValueOnce(data);
    const flow = useReceiving(); await flow.scan('CAR-1');
    expect(flow.application.value).toBeNull(); expect(flow.canReceive.value).toBe(false);
  });
  it('从待接收清单指定申请，提交实扫料车与最新申请版本', async () => {
    const data = application('VEHICLE');
    const { eligibility, ...summary } = data.task;
    data.task.version = 12;
    vi.spyOn(pendingReceivingApi, 'query').mockResolvedValue({ records: [summary], total: 1, size: 20, current: 1, pages: 1 });
    const query = vi.mocked(api.scanApplication).mockResolvedValueOnce(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => wholeReceipt(input));
    const list = usePendingReceiving(); await list.query();
    const flow = useReceiving(); await flow.scan('CAR-1', list.items.value[0].applicationId);
    expect(query).toHaveBeenCalledWith('CAR-1', summary.applicationId); expect(flow.canClearWms.value).toBe(false);
    expect(confirm).not.toHaveBeenCalled(); await flow.submit();
    expect(confirm).toHaveBeenCalledWith({ requestId: expect.any(String), applicationId: summary.applicationId, version: 12,
      object: { containerType: 'VEHICLE', containerCode: 'CAR-1' }, pendingBoxDetailIds: ['1', '2', '3'] });
    expect(flow.pendingConfirmation.value).toBeNull();
  });
  it('accepts material lines without optional names and units', async () => {
    vi.spyOn(api, 'query').mockResolvedValue(snapshot()); const flow = useReceiving(); await flow.scan('BOX-1');
    expect(flow.canReceive.value).toBe(true);
  });
  it('uses the application version even when the optional detail number is absent and container snapshots have different versions', async () => {
    const data = application('VEHICLE');
    Reflect.deleteProperty(data.task, 'applicationNo');
    data.task!.object = { ...data.object, version: 2 };
    vi.mocked(api.scanApplication).mockResolvedValueOnce(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => receipt(input, 3));
    const flow = useReceiving();
    await flow.scan('CAR-1'); await flow.submit();
    expect(confirm.mock.lastCall?.[0].version).toBe(7);
    expect(flow.pendingConfirmation.value).toBeNull();
  });
  it.each(['BOX', 'VEHICLE'] as const)('扫码 %s 多申请只允许从候选选一张，重查不得串单', async type => {
    const selected = application(type, '2');
    const { object } = selected;
    const choices = { ...emptyApplication(object.containerCode), applicationChoices: [
      { applicationId: '1', applicationNo: 'JK-1' }, { applicationId: '2', applicationNo: 'JK-2' }
    ] };
    const query = vi.mocked(api.scanApplication).mockResolvedValueOnce(choices).mockResolvedValueOnce(choices)
      .mockResolvedValueOnce(application(type, '1')).mockResolvedValueOnce(choices).mockResolvedValueOnce(selected);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving();
    await flow.scan(object.containerCode); await flow.chooseApplication('8'); await flow.submit();
    expect(flow.selection.value?.choices).toHaveLength(2); expect(query).toHaveBeenCalledOnce();
    flow.closeSelection(); expect(flow.disabled.value).toBe(false);
    await flow.scan(object.containerCode); await flow.chooseApplication('2');
    expect(flow.canReceive.value).toBe(false); expect(flow.application.value).toBeNull();
    await flow.scan(object.containerCode); await flow.chooseApplication('2');
    expect(query).toHaveBeenLastCalledWith(object.containerCode, '2'); expect(confirm).not.toHaveBeenCalled();
    await flow.submit(); expect(confirm.mock.calls[0][0].applicationId).toBe('2');
  });
  it.each(['同码异类', '仍然多单'])('选单后返回%s时，不允许沿用错误范围或回退运输任务', async fault => {
    const choices = { ...emptyApplication('BOX-1'), applicationChoices: [
      { applicationId: '1', applicationNo: 'JK-1' }, { applicationId: '2', applicationNo: 'JK-2' }
    ] };
    const wrongObject = { ...application('BOX', '2'), object: { ...choices.object, containerType: 'VEHICLE' as const } };
    vi.mocked(api.scanApplication).mockResolvedValueOnce(choices).mockResolvedValueOnce(fault === '同码异类' ? wrongObject : choices);
    const legacy = vi.spyOn(api, 'query');
    const confirm = vi.spyOn(api, 'confirm');
    const flow = useReceiving();
    await flow.scan('BOX-1'); await flow.chooseApplication('2'); await flow.submit();
    expect(flow.selection.value).toBeNull();
    expect(flow.canReceive.value).toBe(false);
    expect(flow.disabled.value).toBe(false);
    expect(flow.notice.value?.text).toContain('重新扫描');
    expect(legacy).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
  it('does not reopen a declined release when the original receiving reply arrives after a successful replay', async () => {
    const box = application('VEHICLE');
    vi.mocked(api.scanApplication).mockResolvedValueOnce(box);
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
  it('扫当前载车可接收其他原车或箱申请，包括车外箱，保留后端资格', async () => {
    const current = { containerType: 'VEHICLE' as const, containerCode: 'CAR-2', version: 22 };
    const data = { ...wholeApplication(), object: current };
    const blocked = application();
    blocked.task.eligibility = { allowed: false, reason: '申请箱内容已变更' };
    vi.mocked(api.scanApplication).mockResolvedValueOnce({ ...blocked, object: current }).mockResolvedValueOnce(data);
    const confirm = vi.spyOn(api, 'confirm').mockImplementation(async input => wholeReceipt(input));
    const flow = useReceiving();
    await flow.scan('CAR-2'); await flow.submit();
    expect(flow.notice.value?.text).toBe('申请箱内容已变更'); expect(confirm).not.toHaveBeenCalled();
    await flow.scan('CAR-2'); expect(flow.application.value?.boxes).toHaveLength(4);
    await flow.submit();
    expect(confirm.mock.calls[0][0]).toEqual({ applicationId: data.task.applicationId, version: 7, requestId: expect.any(String),
      object: { containerType: 'VEHICLE', containerCode: 'CAR-2' }, pendingBoxDetailIds: data.pendingBoxDetailIds });
  });
  it('keeps the direct request through a transport receipt with the same numeric ID and manually replays after reopening', async () => {
    vi.mocked(api.scanApplication).mockResolvedValueOnce(application('VEHICLE'));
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
