import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePanelPacking } from '../../composables/usePanelPacking';
import { useVehicleLoadSummary } from '../../composables/useVehicleLoadSummary';
import { containerDetailsApi } from '../containerDetails';
import { ApiRequestError } from '../nariRequest';
import {
  panelPackingApi as api, type BoxBindings, type Panel, type PanelTransferDraft,
  type PanelTransferPreview, type PanelTransferReceipt
} from '../panelPacking';

let account = 'operator';
const query = (version = 4, codes: string[] = ['OLD']): BoxBindings => ({
  box: { containerCode: 'B2', containerType: 'BOX', version }, empty: false, contentState: 'LOADED',
  eligibility: { allowed: true }, totalQuantity: codes.length,
  bindings: codes.map(panelCode => ({ panelCode, id: panelCode, version: 1, bindingMode: 'BY_CODE',
    materialCode: 'M', materialBatch: '01', orderNo: 'O', quantity: 1 }))
});
const panel = (panelCode: string, currentBoxCode?: string): Panel => ({
  panelCode, currentBoxCode, materialCode: 'M', orderNo: 'O', eligibility: { allowed: !currentBoxCode }
});
const preview = (input: PanelTransferDraft, mixed = false): PanelTransferPreview => ({
  ...input, resultType: 'CONFIRMATION_REQUIRED', message: '请核对来源', mixed, confirmationToken: 'preview-key'
});
const success = (input: PanelTransferDraft): PanelTransferReceipt => ({
  resultType: 'SUCCESS', requestId: input.requestId, boxCode: input.boxCode, version: input.version + 1,
  affectedCount: input.items.length, materialQuantity: input.items.length + 1
});

async function staged() {
  const flow = usePanelPacking();
  await flow.scan('B2'); flow.keepBindings();
  await flow.scan(' 000123 ');
  return flow;
}

beforeEach(() => {
  account = 'operator';
  vi.stubGlobal('uni', { getStorageSync: () => ({ token: 'test', user: { account } }), setStorageSync: vi.fn() });
  vi.spyOn(api, 'getBox').mockResolvedValue(query());
  vi.spyOn(api, 'getPanel').mockImplementation(async code => panel(code, code === 'NEW' ? undefined : 'B1'));
  vi.spyOn(api, 'unbindSelected'); vi.spyOn(api, 'unbindAll'); vi.spyOn(api, 'bind');
});
afterEach(() => {
  expect(api.unbindSelected).not.toHaveBeenCalled();
  expect(api.unbindAll).not.toHaveBeenCalled();
  expect(uni.setStorageSync).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('板件扫码绑箱 · 待转箱', () => {
  it('按单板归属判断，当前箱、清单重复、无原箱禁用和解析异常均不入列', async () => {
    const flow = await staged();
    await flow.scan('OLD'); expect(flow.notice.value?.text).toContain('已在当前箱');
    await flow.scan('000123'); expect(flow.notice.value?.text).toContain('已扫描');
    expect(api.getPanel).toHaveBeenCalledOnce();
    vi.mocked(api.getPanel).mockResolvedValueOnce(panel('P2', 'B2'))
      .mockResolvedValueOnce({ ...panel('P3'), eligibility: { allowed: false, reason: '受保护' } })
      .mockResolvedValueOnce(panel('P4', '   '));
    await flow.scan('P2'); expect(flow.notice.value?.text).toContain('已在当前箱');
    await flow.scan('P3'); expect(flow.notice.value?.text).toBe('受保护');
    await flow.scan('P4'); expect(flow.notice.value?.text).toContain('不完整');
    expect(flow.pending.value).toEqual([panel('000123', 'B1')]);
    const transfer = vi.spyOn(api, 'transfer');
    flow.remove('000123'); await flow.submit();
    expect(transfer).not.toHaveBeenCalled();
    await flow.scan('NEW');
    vi.mocked(api.bind).mockRejectedValueOnce(new Error('ordinary'));
    await flow.submit(); expect(api.bind).toHaveBeenCalledOnce(); expect(transfer).not.toHaveBeenCalled();
  });

  it('拼板逐项去重并区分多原箱，预览取消零写入，混料确认原序提交，成功后刷新目标与在用车载汇总', async () => {
    const flow = await staged();
    vi.spyOn(api, 'getJoint').mockResolvedValue({ candidates: [
      panel('OLD'), panel('000123', 'B1'), panel('SAME', 'B2'), panel('NEW'), panel('000002', 'B3'), panel('NEW')
    ] });
    await flow.getJoint();
    expect(flow.pending.value.map(row => row.panelCode)).toEqual(['000123', 'NEW', '000002']);
    const send = vi.spyOn(api, 'transfer').mockImplementation(async input => preview(input, true));
    await flow.submit();
    const items = [{ panelCode: '000123', fromBoxCode: 'B1' }, { panelCode: 'NEW' }, { panelCode: '000002', fromBoxCode: 'B3' }];
    const first = send.mock.calls[0][0];
    expect(first).toStrictEqual({ requestId: expect.any(String), version: 4, boxCode: 'B2', items });
    expect(flow.transferPreview.value).toMatchObject({ moving: 2, mixed: true, message: '请核对来源', items });
    expect(flow.transferPreview.value).not.toHaveProperty('confirmationToken');
    flow.pause(); flow.resume(); await flow.scan('P'); flow.remove('NEW'); await flow.submit();
    expect(send).toHaveBeenCalledOnce(); expect(flow.pending.value).toHaveLength(3);
    flow.cancelTransfer(); await flow.confirmTransfer();
    expect(send).toHaveBeenCalledOnce(); expect(flow.transferPreview.value).toBeNull();
    expect(flow.box.value?.totalQuantity).toBe(1);
    await flow.submit();
    const scope = effectScope();
    const summary = vi.spyOn(containerDetailsApi, 'summary').mockResolvedValue({
      vehicleCode: 'V', loadedBoxCount: 1, totalMaterialQuantity: 1, orderCount: 1
    });
    try {
      await scope.run(() => useVehicleLoadSummary().refresh(['V']));
      vi.mocked(api.getBox).mockResolvedValueOnce(query(5, ['OLD', '000123', 'NEW', '000002']));
      send.mockImplementationOnce(async input => success(input));
      await Promise.all([flow.confirmTransfer(), flow.confirmTransfer()]);
      expect(summary).toHaveBeenCalledTimes(2);
    } finally { scope.stop(); }
    expect(send).toHaveBeenCalledTimes(3);
    expect(new Set(send.mock.calls.map(([body]) => body.requestId)).size).toBe(3);
    expect(send.mock.calls[2][0]).toStrictEqual({ ...first, requestId: expect.any(String),
      confirmMixed: true, confirmTransfer: true, confirmationToken: 'preview-key' });
    expect(api.getBox).toHaveBeenCalledTimes(2); expect(api.getBox).toHaveBeenLastCalledWith('B2');
    expect(api.bind).not.toHaveBeenCalled(); expect(flow.box.value).toBeNull(); expect(flow.pending.value).toEqual([]);
    expect(flow.notice.value?.text).toContain('转箱成功'); expect(flow.transferPreview.value).toBeNull();
  });

  it('预览超时和确认 503 分阶段原样重试，不因查询失败重复写入', async () => {
    const flow = await staged();
    const send = vi.spyOn(api, 'transfer').mockRejectedValueOnce(new Error('timeout'))
      .mockImplementationOnce(async input => preview(input))
      .mockRejectedValueOnce(new ApiRequestError('断网', 503)).mockImplementationOnce(async input => success(input));
    await flow.submit(); await flow.submit();
    expect(send.mock.calls[1][0]).toStrictEqual(send.mock.calls[0][0]);
    await flow.confirmTransfer();
    expect(flow.transferUncertain.value).toBe(true); expect(flow.notice.value?.error).toBe(true);
    flow.cancelTransfer(); flow.remove('000123'); await flow.submit();
    expect(flow.pending.value).toHaveLength(1); expect(send).toHaveBeenCalledTimes(3);
    vi.mocked(api.getBox).mockRejectedValueOnce(new Error('read failed'));
    await flow.confirmTransfer();
    expect(send.mock.calls[3][0]).toStrictEqual(send.mock.calls[2][0]);
    expect(send.mock.calls[2][0]).toMatchObject({ confirmMixed: false, confirmTransfer: true });
    expect(send.mock.calls[2][0].requestId).not.toBe(send.mock.calls[0][0].requestId);
    expect(flow.notice.value?.text).toContain('转箱成功，目标箱刷新失败');
    await flow.submit(); expect(send).toHaveBeenCalledTimes(4);
  });

  it('409 丢弃旧凭据，手动刷新才更新版本，归属变化须移除重扫后再预览', async () => {
    const flow = await staged();
    const send = vi.spyOn(api, 'transfer').mockImplementation(async input => preview(input));
    await flow.submit();
    send.mockRejectedValueOnce(new ApiRequestError('板件已被转到 C', 409));
    await flow.confirmTransfer();
    expect(flow.notice.value?.text).toContain('板件已被转到 C');
    expect(flow.transferPreview.value).toBeNull(); expect(flow.needsRefresh.value).toBe(true);
    expect(flow.pending.value[0].currentBoxCode).toBe('B1');
    await flow.submit(); expect(send).toHaveBeenCalledTimes(2);
    vi.mocked(api.getBox).mockResolvedValueOnce(query(9));
    await flow.refreshTarget(); expect(send).toHaveBeenCalledTimes(2);
    flow.remove('000123'); vi.mocked(api.getPanel).mockResolvedValueOnce(panel('000123', 'C'));
    await flow.scan('000123'); await flow.submit();
    expect(send.mock.calls[2][0]).toStrictEqual({ requestId: expect.any(String), version: 9, boxCode: 'B2',
      items: [{ panelCode: '000123', fromBoxCode: 'C' }] });
  });

  it.each([400, 404, 405])('拒绝或未部署 %s 保留清单且绝不降级', async status => {
    const flow = await staged();
    vi.spyOn(api, 'transfer').mockRejectedValue(new ApiRequestError('无资格', status));
    await flow.submit();
    expect(flow.notice.value?.text).toContain(status === 400 ? '无资格' : '暂不可用');
    expect(flow.pending.value).toHaveLength(1); expect(flow.transferPreview.value).toBeNull();
    expect(api.bind).not.toHaveBeenCalled();
  });

  it('预览来源或凭据异常、阶段错误以及确认数量不符均不得判定成功', async () => {
    const flow = await staged();
    const send = vi.spyOn(api, 'transfer')
      .mockImplementationOnce(async input => ({ ...preview(input), items: [ { panelCode: '000123', fromBoxCode: 'C' } ] }))
      .mockImplementationOnce(async input => ({ ...preview(input), confirmationToken: '' }))
      .mockImplementationOnce(async input => success(input))
      .mockImplementationOnce(async input => preview(input))
      .mockImplementationOnce(async input => ({ ...success(input), affectedCount: 0 }));
    for (let i = 0; i < 3; i++) {
      await flow.submit(); expect(flow.transferPreview.value).toBeNull(); expect(flow.notice.value?.error).toBe(true);
    }
    await flow.submit(); await flow.confirmTransfer();
    expect(send).toHaveBeenCalledTimes(5);
    expect(flow.pending.value).toHaveLength(1); expect(flow.transferUncertain.value).toBe(true);
  });

  it('更换操作员或清单变化后禁止沿用旧确认凭据', async () => {
    const flow = await staged();
    const send = vi.spyOn(api, 'transfer').mockImplementation(async input => preview(input));
    await flow.submit(); account = 'other'; await flow.confirmTransfer();
    expect(send).toHaveBeenCalledOnce(); expect(flow.transferPreview.value).toBeNull();
    await flow.submit(); flow.pending.value[0].currentBoxCode = 'C'; await flow.confirmTransfer();
    expect(send).toHaveBeenCalledTimes(2); expect(flow.transferPreview.value).toBeNull();
  });
});
