import { computed, ref, shallowRef } from 'vue';
import { getCurrentApiBaseUrl, getCurrentUser } from '../services/auth';
import type { ContainerRef } from '../services/locationBinding';
import { validSubmission, type SubmissionInput } from './usePendingSubmission';

interface Entry { input: SubmissionInput; reason: string }
function sameContainer(left: ContainerRef, right: ContainerRef) {
  return left.containerCode === right.containerCode && left.containerType === right.containerType;
}

export function useWarehouseApplicationPending() {
  const environment = getCurrentApiBaseUrl();
  const account = getCurrentUser()?.account || '';
  const key = `foundation.warehouse-applications.real.${environment}.${account}`;
  const sameScope = () => environment === getCurrentApiBaseUrl() && account === (getCurrentUser()?.account || '');
  const entries = shallowRef<Entry[]>([]);
  const selected = shallowRef<ContainerRef | null>(null);
  const storageError = ref('');
  const pending = computed(() => {
    const target = selected.value;
    return target ? entries.value.find(entry => sameContainer(entry.input.object, target)) ?? null : null;
  });

  function read(): Entry[] {
    try {
      const stored = uni.getStorageSync(key);
      if (stored === '' || stored == null) return [];
      // Older APKs saved one entry directly under the same account/environment key.
      const rows = Array.isArray(stored) ? stored : [stored];
      if (!rows.every(row => validSubmission(row?.input) && typeof row.reason === 'string' && row.reason.trim())) throw new Error();
      return rows;
    } catch {
      storageError.value = '无法读取有效的本地操作记录，请保留记录并核实，勿重复提交';
      throw new Error(storageError.value);
    }
  }
  function write(rows: Entry[]) {
    try { uni.setStorageSync(key, rows.length ? rows : null); }
    catch {
      storageError.value = '本地操作记录更新失败，请核实后重新读取记录';
      throw new Error(storageError.value);
    }
    entries.value = rows;
  }
  function restore(target?: ContainerRef | null) {
    if (!sameScope()) { storageError.value = '账号或环境已变化，请重新进入页面'; return; }
    try {
      entries.value = read();
      selected.value = target === undefined ? entries.value[entries.value.length - 1]?.input.object ?? null : target;
      storageError.value = '';
    } catch { /* read() exposes the storage error on the page. */ }
  }
  function begin(input: SubmissionInput, replay: boolean) {
    const rows = read();
    const previous = rows.find(row => sameContainer(row.input.object, input.object));
    entries.value = rows;
    selected.value = input.object;
    if (replay ? previous?.input.requestId !== input.requestId : !!previous) {
      throw new Error('该容器的申请记录已变化，请重新扫描');
    }
    if (!replay) write([...rows, { input, reason: '正在确认本次缴库申请结果' }]);
  }
  function settle(id: string, failure?: string) {
    // Re-read before applying a late response so other containers' records survive.
    const rows = read();
    if (!rows.some(row => row.input.requestId === id)) { entries.value = rows; return; }
    write(failure === undefined ? rows.filter(row => row.input.requestId !== id)
      : rows.map(row => row.input.requestId === id ? { ...row, reason: failure } : row));
  }

  restore();
  const blocked = (code: string) => read().some(row => row.input.object.containerType === 'BOX' && row.input.object.containerCode === code);
  return { pending, storageError, blocked, sameScope, restore, select: (target: ContainerRef | null) => { selected.value = target; }, begin, settle };
}
