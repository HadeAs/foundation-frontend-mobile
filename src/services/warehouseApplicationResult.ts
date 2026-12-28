import type { ApplicationReceipt } from './warehouseApplication';

export const applicationEvent = 'nari_warehouse_applications_submit';
export type ApplicationProof = Pick<ApplicationReceipt, 'requestId' | 'applicationNo' | 'sapDocumentNos'>;
export type ApplicationResult =
  | { kind: 'VERIFY' }
  | { kind: 'SUCCEEDED'; receipt: ApplicationProof }
  | { kind: 'SAP_REJECTED' | 'SAP_PARTIAL' | 'SAP_UNKNOWN' | 'PRE_SAP_FAILURE'; reason: string };

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

export function validApplicationReceipt(value: unknown, id: string): value is ApplicationProof {
  const receipt = value as Partial<ApplicationReceipt> | null;
  return nonblank(id) && receipt?.requestId === id && nonblank(receipt.applicationNo) &&
    Array.isArray(receipt.sapDocumentNos) && receipt.sapDocumentNos.length > 0 && receipt.sapDocumentNos.every(nonblank);
}

// Called only for HTTP 200/code=0. The two snapshots are JSON strings in the current backend.
export function classifyApplicationRecord(data: unknown, id: string): ApplicationResult {
  const page = data as { total?: number; records?: unknown[] } | null;
  const pending = { kind: 'VERIFY' } as const;
  if (!nonblank(id) || page?.total !== 1 || !Array.isArray(page.records) || page.records.length !== 1) return pending;
  const row = page.records[0] as Record<string, unknown> | null;
  if (row?.requestId !== id || row.eventType !== applicationEvent || !nonblank(row.afterState)) return pending;
  try {
    const state = JSON.parse(row.afterState);
    const reason = nonblank(state?.reason) ? state.reason : '';
    switch (state?.status) {
      case 'SAP_REJECTED': case 'SAP_PARTIAL': case 'SAP_UNKNOWN':
        return { kind: state.status, reason };
      case 'MES_REJECTED': case 'MES_FAILED': case 'TOKEN_FAILED': case 'SAP_NOT_SENT':
        return { kind: 'PRE_SAP_FAILURE', reason };
      case 'SUCCEEDED': {
        if (!nonblank(row.resultSnapshot)) return pending;
        const receipt: unknown = JSON.parse(row.resultSnapshot);
        return validApplicationReceipt(receipt, id) ? { kind: 'SUCCEEDED', receipt } : pending;
      }
      default: return pending;
    }
  } catch { return pending; }
}
