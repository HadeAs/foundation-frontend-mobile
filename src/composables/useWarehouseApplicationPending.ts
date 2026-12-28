import { computed, ref, shallowRef } from 'vue';
import { getCurrentApiBaseUrl, getCurrentUser } from '../services/auth';
import { batchEndpoint, singleEndpoint, warehouseApplicationApi, type BatchApplication } from '../services/warehouseApplication';
import type { ApplicationResult } from '../services/warehouseApplicationResult';
import { validBatch } from '../services/warehouseBatch';
import { validSubmission, type SubmissionInput } from './usePendingSubmission';

export type ApplicationInput = SubmissionInput | BatchApplication;
export interface PendingApplication {
  input: ApplicationInput;
  endpoint: typeof singleEndpoint | typeof batchEndpoint;
  boxCodes: string[];
  kind: 'VERIFY' | 'SAP_PARTIAL' | 'SAP_UNKNOWN';
  reason: string;
  recordReason?: string;
  httpStatus?: number;
  traceId?: string;
  responseBody?: unknown;
  conflict?: boolean;
}

export function vehicleCode(input: ApplicationInput) {
  return 'object' in input && input.object.containerType === 'VEHICLE' ? input.object.containerCode : '';
}

function originalBoxes(input: ApplicationInput) {
  if ('boxes' in input) return input.boxes.map(item => item.boxCode);
  return input.object.containerType === 'BOX' ? [input.object.containerCode] : [];
}

function sameInput(a: ApplicationInput, b: ApplicationInput) {
  if (a.requestId !== b.requestId) return false;
  if ('boxes' in a) return 'boxes' in b && a.boxes.length === b.boxes.length &&
    a.boxes.every((box, i) => box.boxCode === b.boxes[i].boxCode && box.version === b.boxes[i].version);
  return 'object' in b && a.version === b.version && a.object.containerType === b.object.containerType &&
    a.object.containerCode === b.object.containerCode;
}

function readEntry(row: PendingApplication, endpoint: PendingApplication['endpoint']): PendingApplication {
  if (!(endpoint === singleEndpoint ? validSubmission(row?.input) : validBatch(row?.input)) ||
      typeof row.reason !== 'string' || !row.reason.trim()) throw new Error();
  const expected = originalBoxes(row.input);
  // Older builds saved only input/reason, and had no snapshot of a vehicle's boxes.
  if (row.endpoint === undefined && row.kind === undefined && row.boxCodes === undefined)
    return { ...row, endpoint, kind: 'VERIFY', boxCodes: expected };
  if (row.endpoint !== endpoint || !['VERIFY', 'SAP_PARTIAL', 'SAP_UNKNOWN'].includes(row.kind) ||
      !Array.isArray(row.boxCodes) || !row.boxCodes.every(code => typeof code === 'string' && !!code.trim()) ||
      (!vehicleCode(row.input) && JSON.stringify(expected) !== JSON.stringify(row.boxCodes))) throw new Error();
  return row;
}

export function useWarehouseApplicationPending() {
  const environment = getCurrentApiBaseUrl();
  const account = getCurrentUser()?.account || '';
  const scope = '.real.' + environment + '.' + account;
  const keys = {
    [singleEndpoint]: 'foundation.warehouse-applications' + scope,
    [batchEndpoint]: 'foundation.warehouse-batch' + scope
  };
  const sameScope = () => !!account && environment === getCurrentApiBaseUrl() && account === getCurrentUser()?.account;
  const entries = shallowRef<PendingApplication[]>([]);
  const selected = ref<string | null>(null);
  const storageError = ref('');
  const pending = computed(() => entries.value.find(row => row.input.requestId === selected.value) ?? null);
  const queries = new Map<string, Promise<ApplicationResult>>();

  function read() {
    if (!sameScope()) {
      storageError.value = '账号或环境已变化，请重新进入页面';
      throw new Error(storageError.value);
    }
    try {
      const rows: PendingApplication[] = [];
      for (const endpoint of [singleEndpoint, batchEndpoint] as const) {
        const stored = uni.getStorageSync(keys[endpoint]);
        if (stored === '' || stored == null) continue;
        for (const row of Array.isArray(stored) ? stored : [stored]) rows.push(readEntry(row, endpoint));
      }
      if (new Set(rows.map(row => row.input.requestId)).size !== rows.length) throw new Error();
      entries.value = rows;
      storageError.value = '';
      return rows;
    } catch {
      storageError.value = '无法读取有效的本地操作记录，请保留记录并核实，勿重复提交';
      throw new Error(storageError.value);
    }
  }
  function write(endpoint: PendingApplication['endpoint'], rows: PendingApplication[]) {
    const subset = rows.filter(row => row.endpoint === endpoint);
    try { uni.setStorageSync(keys[endpoint], subset.length ? subset : null); }
    catch {
      storageError.value = '本地操作记录更新失败，请核实后重新读取记录';
      throw new Error(storageError.value);
    }
    entries.value = rows;
  }
  function restore(target?: string | null) {
    try {
      const rows = read();
      selected.value = target === undefined ? rows[rows.length - 1]?.input.requestId ?? null : target;
    } catch { /* The page shows storageError and blocks writes. */ }
  }
  function overlap(codes: string[]) {
    const set = new Set(codes);
    return read().find(row => set.has(vehicleCode(row.input)) || row.boxCodes.some(code => set.has(code)));
  }
  function begin(input: ApplicationInput, vehicleBoxes: string[]) {
    const endpoint = 'boxes' in input ? batchEndpoint : singleEndpoint;
    const boxCodes = vehicleCode(input) ? vehicleBoxes : originalBoxes(input);
    const entry = readEntry({ input, endpoint, boxCodes, kind: 'VERIFY', reason: '未收到完整回执，请核实原请求' }, endpoint);
    if (overlap([vehicleCode(input), ...boxCodes].filter(Boolean))) throw new Error('本次申请包含待核实的车或箱，请核实原请求');
    if (entries.value.some(row => row.input.requestId === input.requestId)) throw new Error('请求号冲突，请核对账号和原申请');
    write(endpoint, [...entries.value, entry]);
    selected.value = input.requestId;
    return entry;
  }
  // Apply a late response only to the exact original request in the original account.
  function check(entry: PendingApplication) {
    const row = read().find(item => item.input.requestId === entry.input.requestId);
    if (!row || row.conflict !== entry.conflict) throw new Error('原申请记录已变化，请核对账号和原请求');
    if (row.endpoint !== entry.endpoint || !sameInput(row.input, entry.input) ||
        JSON.stringify(row.boxCodes) !== JSON.stringify(entry.boxCodes)) {
      write(row.endpoint, entries.value.map(item => item === row ? { ...row, conflict: true } : item));
      throw new Error('原申请记录已变化，请核对账号和原请求');
    }
    return row;
  }
  function settle(entry: PendingApplication, update?: Partial<Omit<PendingApplication, 'input' | 'endpoint' | 'boxCodes'>>) {
    const row = check(entry);
    const next = update && { ...row, ...update };
    write(row.endpoint, next ? entries.value.map(item => item === row ? next : item) : entries.value.filter(item => item !== row));
    return next;
  }

  // Page recovery, scanning and the manual button can all hit the same request.
  // Share both the GET and its settlement, independently of the visible scan list.
  async function reconcile(entry: PendingApplication): Promise<ApplicationResult> {
    const original = check(entry);
    if (original.conflict) return { kind: 'VERIFY' };
    const id = original.input.requestId;
    const existing = queries.get(id);
    if (existing) return existing;
    const query = verifyOriginal(original);
    queries.set(id, query);
    try { return await query; }
    finally { queries.delete(id); }
  }

  async function verifyOriginal(entry: PendingApplication): Promise<ApplicationResult> {
    let result: ApplicationResult;
    try { result = await warehouseApplicationApi.verify(entry.input.requestId); }
    catch { return { kind: 'VERIFY' }; }
    if (!sameScope()) return { kind: 'VERIFY' };
    switch (result.kind) {
      case 'SAP_REJECTED': case 'PRE_SAP_FAILURE': case 'SUCCEEDED':
        settle(entry);
        break;
      case 'SAP_PARTIAL': case 'SAP_UNKNOWN':
        if (entry.kind !== result.kind || entry.recordReason !== result.reason)
          settle(entry, { kind: result.kind, recordReason: result.reason });
        break;
    }
    return result;
  }

  restore();
  return { entries, pending, storageError, overlap, sameScope, restore, select: (id: string | null) => { selected.value = id; }, begin, reconcile, settle };
}
