import type { ApplicationObject, BatchApplication, BoxContents } from './warehouseApplication';

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 128;
export function validBatch(value: unknown): value is BatchApplication {
  const input = value as BatchApplication;
  return !!input && typeof input.requestId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(input.requestId) &&
    Object.keys(input).length === 2 && Array.isArray(input.boxes) && input.boxes.length > 0 && input.boxes.length <= 1000 &&
    input.boxes.every(row => row && Object.keys(row).length === 2 && text(row.boxCode) && Number.isSafeInteger(row.version) && row.version > 0) &&
    new Set(input.boxes.map(row => row.boxCode)).size === input.boxes.length;
}

export function checkedContents(value: ApplicationObject, code: string) {
  if (!value?.eligibility?.allowed) throw new Error(value?.eligibility?.reason || '当前料箱不可缴库');
  const box = value.boxes?.[0];
  // The shared application query has already validated the snapshot, versions and totals.
  if (value.scanType !== 'BOX' || value.object.containerCode !== code) throw new Error('料箱信息不匹配，请重新扫描');
  if (value.object.runtimeUsage === 'FIXTURE') throw new Error('治具箱不能加入多箱申请');
  if (value.object.contentState === 'EMPTY' || !box?.materials.length) throw new Error('当前料箱无可申请的板件');
  if (box.materials.some(row => row.lineType !== 'PANEL')) throw new Error('多箱申请只支持按唯一码绑定的料箱');
  return box;
}

export function matchesContents(previous: BoxContents, latest: BoxContents) {
  const byPanel = new Map(previous.materials.map(line => [line.panelCode, line]));
  return previous.version === latest.version && byPanel.size === latest.materials.length && latest.materials.every(row => {
    const line = byPanel.get(row.panelCode);
    return !!line && line.quantity === row.quantity && line.orderNo === row.orderNo && line.materialCode === row.materialCode &&
      line.materialBatch === row.materialBatch && line.orderLineNo === row.orderLineNo;
  });
}
