import type { ApplicationObject, BatchApplication } from '../services/warehouseApplication';
import { checkedContents, matchesContents, validBatch } from '../services/warehouseBatch';
import { requestId } from '../services/nariRequest';

export function useWarehouseBatch() {
  function checkList(rows: ApplicationObject[]) {
    if (rows.length > 1000) throw new Error('本次申请最多 1000 箱');
    const seen = new Set<string>();
    for (const row of rows) {
      const box = checkedContents(row, row.object.containerCode);
      for (const line of box.materials) {
        if (seen.has(line.panelCode!)) throw new Error(box.boxCode + ' · 板件重复，请核实箱内明细');
        seen.add(line.panelCode!);
      }
    }
  }

  async function prepare(rows: ApplicationObject[], current: () => boolean,
    read: (code: string) => Promise<ApplicationObject>, replace: (row: ApplicationObject) => void) {
    checkList(rows);
    const boxes: BatchApplication['boxes'] = [];
    for (const row of rows) {
      if (!current()) return;
      const code = row.object.containerCode;
      try {
        const latest = await read(code);
        if (!current()) return;
        const box = checkedContents(latest, code);
        if (!matchesContents(row.boxes[0], box)) {
          replace(latest);
          throw new Error('版本或板件已变化，请重新核对');
        }
        boxes.push({ boxCode: box.boxCode, version: box.version });
      } catch (error) {
        throw new Error(code + ' · ' + (error instanceof Error ? error.message : '查询失败'));
      }
    }
    const input = { requestId: requestId(), boxes };
    if (!validBatch(input)) throw new Error('料箱数量或版本无效');
    return input;
  }

  return { checkList, prepare };
}
