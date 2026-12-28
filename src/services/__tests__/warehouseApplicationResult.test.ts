import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWarehouseApplication } from '../../composables/useWarehouseApplication';
import { usePendingSubmission, validSubmission } from '../../composables/usePendingSubmission';
import { applicationEvent, classifyApplicationRecord, validApplicationReceipt } from '../warehouseApplicationResult';
import { warehouseApplicationApi as api, batchEndpoint, singleEndpoint, type ApplicationObject } from '../warehouseApplication';
import { seedTestSession } from './helpers/authSession';

const receipt = (requestId: string) => ({ requestId, applicationNo: 'JK-08', sapDocumentNos: ['SAP-08', 'SAP-09'] });
const record = (requestId: string, status: string, reason = '') => ({
  requestId, eventType: applicationEvent, afterState: JSON.stringify({ status, reason }),
  resultSnapshot: JSON.stringify(receipt(requestId)), beforeState: 'DO-NOT-PERSIST'
});
const page = (requestId: string, status: string, reason = '') => ({ total: 1, records: [record(requestId, status, reason)] });

describe('缴库申请回执与操作记录', () => {
  const valid = record('id', 'SUCCEEDED');
  it.each([null, {}, { total: 0, records: [] }, { total: 2, records: [valid] }, { total: 1, records: [valid, valid] },
    ...[null, { ...valid, requestId: 'other' }, { ...valid, eventType: 'other' }, { ...valid, afterState: '{' },
      { ...valid, afterState: { status: 'SAP_REJECTED' } }, { ...valid, resultSnapshot: 'invalid' },
      { ...valid, resultSnapshot: JSON.stringify(receipt('other')) }, record('id', 'SAP_SUCCEEDED'),
      record('id', 'RUNNING'), record('id', 'UNRECOGNIZED')].map(row => ({ total: 1, records: [row] }))
  ])('无唯一匹配或无终态时保留原申请 %#', data => {
    expect(classifyApplicationRecord(data, 'id')).toEqual({ kind: 'VERIFY' });
  });
  it.each([{}, { requestId: 'other' }, { applicationNo: '  ' }, { sapDocumentNos: [] }, { sapDocumentNos: ['SAP', ''] },
    { sapDocumentNos: [1] }, { sapDocumentNos: 'SAP' }])('校验直接回执和补查快照的同一组字段 %#', override => {
    const value = Object.keys(override).length ? { ...receipt('id'), ...override } : {};
    expect(validApplicationReceipt(value, 'id')).toBe(false);
    const row = { ...valid, resultSnapshot: JSON.stringify(value) };
    expect(classifyApplicationRecord({ total: 1, records: [row] }, 'id')).toEqual({ kind: 'VERIFY' });
  });
});

function snapshot(code: string, version: number): ApplicationObject {
  const vehicle = code.startsWith('CAR');
  const scanType = vehicle ? 'VEHICLE' : 'BOX';
  const boxes = (vehicle ? ['A', 'B'] : [code]).map(boxCode => ({
    boxCode, version, materialQuantity: 1,
    materials: [{ lineType: 'PANEL' as const, panelCode: 'MU-' + boxCode, materialCode: 'MAT', orderNo: 'SO', quantity: 1 }]
  }));
  return { scanCode: code, scanType, object: { containerType: scanType, containerCode: code, version },
    boxes, totalMaterialQuantity: boxes.length, eligibility: { allowed: true } };
}

describe('缴库申请通过真实服务边界核实结果', () => {
  const storage = new Map<string, unknown>();
  const calls: { method?: string; url: string; data: { requestId: string } }[] = [];
  let version: number;
  let status: string;
  let postStatus: number;
  let postCode: number;
  let getStatus: number;
  let getCode: number;
  let message: string;
  beforeEach(() => {
    storage.clear(); calls.length = 0;
    version = 2; status = 'SAP_PARTIAL'; postStatus = 503; postCode = 500; getStatus = 200; getCode = 0;
    message = 'SAP已受理部分订单，请核实';
    vi.stubEnv('UNI_PLATFORM', 'h5');
    vi.stubGlobal('uni', {
      getStorageSync: (key: string) => storage.get(key) ?? '',
      setStorageSync: (key: string, value: unknown) => storage.set(key, structuredClone(value)),
      request(options: UniNamespace.RequestOptions) {
        const { url, method } = options;
        const data = options.data as { requestId: string };
        calls.push({ url, method, data });
        if (method === 'POST' && !postStatus) return options.fail?.({ errMsg: 'request:fail timeout' });
        const statusCode = method === 'POST' ? postStatus : getStatus;
        const body = method === 'POST'
          ? { code: postCode, message, traceId: 'trace-post', data: postCode ? null : receipt(data.requestId) }
          : { code: getCode, data: page(data.requestId, status, '生产订单领料金额比例未达到80%') };
        options.success?.({ statusCode, data: body, header: {}, cookies: [] });
      }
    });
    seedTestSession();
    vi.spyOn(api, 'getObject').mockImplementation(async code => snapshot(code, version));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each(['SAP_REJECTED', 'MES_REJECTED', 'MES_FAILED', 'TOKEN_FAILED', 'SAP_NOT_SENT'])(
    '%s 仅结束本次请求，修正后重扫取得新版本和新请求号', async result => {
      status = result; postStatus = result === 'SAP_REJECTED' ? 409 : 503;
      postCode = postStatus === 409 ? 40900 : 500; message = '申请未通过';
      const flow = useWarehouseApplication();
      await flow.scan('A'); await flow.submit();
      expect(calls.map(c => c.method)).toEqual(['POST', 'GET']);
      expect(calls[1].data).toEqual({ requestId: calls[0].data.requestId, eventType: applicationEvent, page: 1, size: 2 });
      expect(flow.rejection.value).toContain('未达到80%');
      expect(flow.pending.value).toBeNull();
      await flow.submit(); expect(calls).toHaveLength(2);
      version = 3; postStatus = 200; postCode = 0;
      await flow.scan('A'); await flow.submit();
      expect(calls[2].data).toMatchObject({ version: 3 });
      expect(calls[2].data.requestId).not.toBe(calls[0].data.requestId);
      expect(flow.notice.value?.text).toContain('JK-08');
      expect(flow.notice.value?.text).toContain('SAP-08、SAP-09');
    });

  it('整车保护所有原箱，重进后只读核实，成功才可衔接缴库发起', async () => {
    const flow = useWarehouseApplication();
    await flow.scan('CAR-1'); await flow.submit();
    const original = calls[0].data;
    expect(flow.pending.value).toMatchObject({ kind: 'SAP_PARTIAL', input: original, endpoint: singleEndpoint,
      boxCodes: ['A', 'B'], traceId: 'trace-post', httpStatus: 503, reason: message,
      responseBody: { code: 500, message, traceId: 'trace-post', data: null } });
    expect(JSON.stringify([...storage.values()])).not.toContain('DO-NOT-PERSIST');
    flow.dispose();
    const next = useWarehouseApplication();
    for (const code of ['A', 'B', 'CAR-1', 'CAR-2']) {
      await next.scan(code); await next.submit();
      expect(next.pending.value?.input).toEqual(original);
      expect(next.canSubmit.value).toBe(false);
    }
    expect(calls).toHaveLength(6);
    expect(calls.slice(1).every(c => c.method === 'GET' && c.data.requestId === original.requestId)).toBe(true);
    status = 'SUCCEEDED';
    await Promise.all([next.verify(), next.verify()]);
    expect(calls).toHaveLength(7);
    expect(calls[6]).toEqual(calls[1]);
    expect(next.completedVehicle.value).toEqual({ code: 'CAR-1', applicationNo: 'JK-08', sapNos: ['SAP-08', 'SAP-09'] });
    expect(useWarehouseApplication().entries.value).toHaveLength(0);
  });

  it('多笔未决批次互不覆盖，禁止拆箱和交叉提交，核实一笔只移除一笔', async () => {
    const flow = useWarehouseApplication();
    await flow.scan('B'); await flow.scan('A'); await flow.submit();
    const first = calls[0].data;
    expect(flow.pending.value).toMatchObject({ endpoint: batchEndpoint, input: first, boxCodes: ['B', 'A'] });
    status = 'SAP_UNKNOWN';
    await flow.scan('C'); await flow.scan('A'); await flow.scan('D'); await flow.submit();
    expect(flow.pending.value).toMatchObject({ kind: 'SAP_UNKNOWN', boxCodes: ['C', 'D'] });
    expect(flow.entries.value).toHaveLength(2);
    const next = useWarehouseApplication();
    await next.scan('B'); await next.submit();
    expect(next.pending.value?.input).toEqual(first);
    status = 'SAP_REJECTED';
    await next.verify();
    expect(next.entries.value.map(e => e.boxCodes)).toEqual([['C', 'D']]);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(2);
    await next.scan('CAR-1'); expect(next.canSubmit.value).toBe(true);
  });

  it('多箱 409 经唯一原记录确认 SAP_REJECTED 后立即清除整批保护', async () => {
    const flow = useWarehouseApplication();
    postStatus = 409; postCode = 40900; status = 'SAP_REJECTED';
    message = 'SAP缴库申请被拒绝';
    await flow.scan('A'); await flow.scan('B'); await flow.submit();
    expect(calls.map(c => [c.method, c.url])).toEqual([
      ['POST', batchEndpoint], ['GET', '/api/v1/business/nari-operation-record']
    ]);
    expect(calls[1].data).toEqual({ requestId: calls[0].data.requestId, eventType: applicationEvent, page: 1, size: 2 });
    expect(flow.rejection.value).toContain('未达到80%');
    expect(useWarehouseApplication().entries.value).toHaveLength(0);
    await flow.scan('B'); await flow.scan('A');
    expect(flow.canSubmit.value).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['单箱', ['A']], ['整车', ['CAR-1']], ['多箱', ['A', 'B']]
  ] as const)('%s 503 最初未决，重进自动查询同一申请，确认拒绝后不再展示旧待核实提示', async (_, codes) => {
    status = 'SAP_UNKNOWN';
    message = '整批申请待核实';
    const first = useWarehouseApplication();
    for (const code of codes) await first.scan(code);
    await first.submit();
    expect(first.pending.value?.kind).toBe('SAP_UNKNOWN');
    first.dispose();
    status = 'SAP_REJECTED';
    const next = useWarehouseApplication();
    await next.resume();
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET', 'GET']);
    expect(calls[2].data).toEqual(calls[1].data);
    expect(calls[2].data.requestId).toBe(calls[0].data.requestId);
    expect(next.rejection.value).toContain('未达到80%');
    expect(next.rejectionMessage.value).toBe('');
    expect(next.pending.value).toBeNull();
    expect(useWarehouseApplication().entries.value).toHaveLength(0);
  });

  it.each([['BOX', 'A'], ['VEHICLE', 'CAR-1']] as const)('旧版 %s 单条缓存进页与重扫共用核实，拒绝后按新版本、新请求号申请', async (containerType, containerCode) => {
    const input = { requestId: 'f9b1199a-4362-430d-bbd5-a57912f3a698', object: { containerCode, containerType }, version: 1 };
    usePendingSubmission('warehouse-applications', validSubmission).save(input, '原申请待核实');
    const flow = useWarehouseApplication();
    status = 'SAP_REJECTED';
    await Promise.all([flow.resume(), flow.scan(containerCode)]);
    expect(calls.map(c => [c.method, c.data.requestId])).toEqual([['GET', input.requestId]]);
    expect(flow.canSubmit.value).toBe(true);
    expect(useWarehouseApplication().entries.value).toHaveLength(0);
    postStatus = 200; postCode = 0;
    await flow.submit();
    expect(calls[1]).toMatchObject({ method: 'POST', url: singleEndpoint, data: { object: input.object, version } });
    expect(calls[1].data.requestId).not.toBe(input.requestId);
  });

  it.each([['CAR-1', 'A'], ['A', 'CAR-2'], ['CAR-1', 'CAR-2']])(
    '重扫关联对象 %s → %s，原申请拒绝后重新读取扫码对象并释放全部原范围', async (original, scan) => {
      postStatus = 0;
      const flow = useWarehouseApplication();
      await flow.scan(original); await flow.submit();
      status = 'SAP_REJECTED';
      const get = vi.mocked(api.getObject).mockClear();
      if (scan === 'CAR-2') get.mockResolvedValueOnce(snapshot(scan, 8));
      version = 9;
      await flow.scan(scan);
      expect(calls.map(c => c.method)).toEqual(['POST', 'GET']);
      expect(calls[1].data.requestId).toBe(calls[0].data.requestId);
      expect(flow.object.value?.object).toMatchObject({ containerCode: scan, version });
      expect(flow.canSubmit.value).toBe(true);
      expect(useWarehouseApplication().entries.value).toHaveLength(0);
    });

  it('扫描原车核实成功后显示原单号和缴库发起询问，不重复缴库', async () => {
    postStatus = 0;
    const flow = useWarehouseApplication();
    await flow.scan('CAR-1'); await flow.submit();
    status = 'SUCCEEDED';
    await flow.scan('CAR-1'); await flow.submit();
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET']);
    expect(flow.completedVehicle.value).toEqual({ code: 'CAR-1', applicationNo: 'JK-08', sapNos: ['SAP-08', 'SAP-09'] });
    expect(flow.pending.value).toBeNull();
    expect(flow.canSubmit.value).toBe(false);
  });

  it('原车的核实结果迟到时，保留同一缓存下新提交的无关单箱和当前清单', async () => {
    postStatus = 0;
    const first = useWarehouseApplication();
    await first.scan('CAR-1'); await first.submit();
    first.dispose();
    let finish!: () => void;
    vi.spyOn(api, 'verify').mockImplementationOnce(id => new Promise(resolve => {
      finish = () => resolve({ kind: 'SUCCEEDED', receipt: receipt(id) });
    }));
    const next = useWarehouseApplication();
    const recovery = next.resume();
    await next.scan('C'); await next.submit();
    expect(calls.map(c => c.method)).toEqual(['POST', 'POST']);
    expect(next.pending.value?.boxCodes).toEqual(['C']);
    await next.scan('D');
    finish();
    await recovery;
    expect(useWarehouseApplication().entries.value.map(row => row.input.requestId)).toEqual([calls[1].data.requestId]);
    expect(next.completedVehicle.value).toBeNull();
    expect(next.boxes.value.map(row => row.scanCode)).toEqual(['D']);
    expect(next.canSubmit.value).toBe(true);
  });

  it('扫到原车上的料箱后核实成功，保留其他已扫箱且不弹出原车发起询问', async () => {
    postStatus = 0;
    const flow = useWarehouseApplication();
    await flow.scan('CAR-1'); await flow.submit();
    status = 'SUCCEEDED';
    await flow.scan('C'); await flow.scan('B');
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET']);
    expect(flow.notice.value?.text).toContain('JK-08');
    expect(flow.completedVehicle.value).toBeNull();
    expect(flow.boxes.value.map(row => row.scanCode)).toEqual(['C']);
    expect(flow.entries.value).toHaveLength(0);
  });

  it('历史申请逐笔核实，仅保留部分成功和无法确认的申请，不重发提交', async () => {
    const flow = useWarehouseApplication();
    postStatus = 0;
    for (const codes of [['A', 'B'], ['C', 'D'], ['E', 'F'], ['G', 'H'], ['I', 'J'], ['K']]) {
      for (const code of codes) await flow.scan(code);
      await flow.submit();
    }
    const ids = calls.map(c => c.data.requestId);
    const verify = vi.spyOn(api, 'verify').mockImplementation(async id => {
      if (id === ids[0]) throw new Error('网络异常');
      if (id === ids[1]) return { kind: 'SAP_PARTIAL', reason: '部分成功' };
      if (id === ids[2]) return { kind: 'SAP_REJECTED', reason: '明确拒绝' };
      if (id === ids[3]) return { kind: 'SUCCEEDED', receipt: receipt(id) };
      return { kind: 'SAP_UNKNOWN', reason: '结果未知' };
    });
    const reopened = useWarehouseApplication();
    await reopened.resume();
    expect(verify.mock.calls.map(([id]) => id).sort()).toEqual([...ids].sort());
    expect(useWarehouseApplication().entries.value.map(entry => [entry.kind, entry.boxCodes])).toEqual([
      ['SAP_UNKNOWN', ['K']], ['VERIFY', ['A', 'B']], ['SAP_PARTIAL', ['C', 'D']], ['SAP_UNKNOWN', ['I', 'J']]
    ]);
    expect(reopened.pending.value?.input.requestId).toBe(ids[4]);
    await reopened.scan('E'); await reopened.scan('F');
    expect(reopened.canSubmit.value).toBe(true);
    expect(calls).toHaveLength(6);
  });

  it.each([[0, 500], [201, 0], [200, 500]])('未获成功响应（%i / %i），不接受非 200 或业务失败的查询', async (http, code) => {
    postStatus = http; postCode = code; status = 'SUCCEEDED';
    const flow = useWarehouseApplication();
    await flow.scan('A'); await flow.submit();
    expect(calls).toHaveLength(1);
    const request = calls[0].data;
    for (const [responseHttp, responseCode] of [[201, 0], [200, 1], [403, 40300]]) {
      getStatus = responseHttp; getCode = responseCode;
      await flow.verify();
      expect(flow.pending.value?.input).toEqual(request);
    }
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
  });

  it('请求号冲突保留原申请，不用其他人的记录解锁', async () => {
    postStatus = 409; message = '相同请求标识不能用于不同申请内容'; status = 'SUCCEEDED';
    const flow = useWarehouseApplication();
    await flow.scan('A'); await flow.submit();
    const next = useWarehouseApplication(); await next.resume(); await next.scan('A'); await next.verify();
    expect(calls).toHaveLength(1);
    expect(next.pending.value?.conflict).toBe(true);
    expect(next.canVerify.value).toBe(false);
  });

  it('查回执期间同号原请求内容变化时不删除新记录', async () => {
    postStatus = 0;
    const flow = useWarehouseApplication();
    await flow.scan('A'); await flow.submit();
    const original = flow.pending.value!;
    const key = [...storage.keys()].find(k => k.startsWith('foundation.warehouse-applications.real.'))!;
    vi.spyOn(api, 'verify').mockImplementationOnce(async id => {
      storage.set(key, [{ ...original, input: { ...original.input, version: 9 } }]);
      return { kind: 'SUCCEEDED', receipt: receipt(id) };
    });
    await flow.verify();
    expect(flow.notice.value?.text).toContain('原申请记录已变化');
    const reopened = useWarehouseApplication();
    expect(reopened.pending.value?.input).toMatchObject({ version: 9 });
    expect(reopened.canVerify.value).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('补查失败保留首次响应，跨账号不发请求，旧账号可继续核实', async () => {
    getStatus = 403;
    const flow = useWarehouseApplication();
    await flow.scan('A'); await flow.submit();
    const prior = flow.pending.value!;
    expect(prior).toMatchObject({ kind: 'VERIFY', traceId: 'trace-post', reason: message });
    seedTestSession('different');
    await flow.verify();
    expect(calls).toHaveLength(2);
    expect(useWarehouseApplication().entries.value).toHaveLength(0);
    seedTestSession();
    const reopened = useWarehouseApplication();
    expect(reopened.pending.value).toEqual(prior);
    getStatus = 200; status = 'SAP_SUCCEEDED';
    await reopened.verify();
    expect(reopened.pending.value).toEqual(prior);
    expect(calls.map(c => c.method)).toEqual(['POST', 'GET', 'GET']);
  });
});
