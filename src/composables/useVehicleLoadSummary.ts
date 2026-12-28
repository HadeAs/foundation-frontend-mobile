import { getCurrentScope, ref, watch } from 'vue';
import { containerDetailsApi, type LoadSummary } from '../services/containerDetails';

interface Row { vehicleCode: string; result?: LoadSummary; error?: string }

// Transfer receipts do not identify the source/target vehicles. Refresh only live page summaries.
const loadRevision = ref(0);
export function invalidateVehicleLoadSummaries() { loadRevision.value++; }

export function useVehicleLoadSummary() {
  const rows = ref<Row[]>([]);
  const completed = ref(false);
  let revision = 0;
  function clear() { revision++; rows.value = []; completed.value = false; }
  async function fetchRow(row: Row) {
    // A removed row is detached. A late response can never replace a new row for the same code.
    try { row.result = await containerDetailsApi.summary(row.vehicleCode); }
    catch (error) { row.error = error instanceof Error ? error.message : '汇总查询失败'; }
  }
  function syncSlots(codes: string[]) {
    if (completed.value) clear();
    const added = new Set(codes);
    rows.value = rows.value.filter(row => added.delete(row.vehicleCode));
    for (const vehicleCode of added) {
      rows.value.push({ vehicleCode });
      void fetchRow(rows.value[rows.value.length - 1]);
    }
  }
  async function refresh(codes: string[], last = false) {
    const id = ++revision;
    completed.value = last;
    rows.value = Array.from(new Set(codes), vehicleCode => ({ vehicleCode }));
    // Limit requests when a single operation covers many vehicles.
    let index = 0;
    async function next() {
      while (revision === id && index < rows.value.length) await fetchRow(rows.value[index++]);
    }
    await Promise.all(Array.from({ length: Math.min(3, rows.value.length) }, next));
  }
  function retry() { return refresh(rows.value.map(row => row.vehicleCode), completed.value); }
  if (getCurrentScope()) watch(loadRevision, () => { if (rows.value.length) void retry(); });
  return { rows, completed, clear, syncSlots, refresh, retry };
}
