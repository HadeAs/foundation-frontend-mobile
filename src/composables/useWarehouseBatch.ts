import { warehouseApplicationApi as api, type ApplicationObject, type BatchApplication } from '../services/warehouseApplication';
import { checkedContents, matchesContents, validBatch } from '../services/warehouseBatch';
import { ApiRequestError, requestId } from '../services/nariRequest';
import { usePendingSubmission } from './usePendingSubmission';

export function useWarehouseBatch(blocked: (code: string) => boolean) {
  // Keep the storage key and payload of unfinished batches from older versions.
  const saved = usePendingSubmission('warehouse-batch', validBatch);
  const { pending, storageError } = saved;

  function overlaps(row: ApplicationObject) {
    return pending.value?.input.boxes.some(item => row.object.containerCode === item.boxCode ||
      row.boxes.some(box => box.boxCode === item.boxCode)) ?? false;
  }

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
        if (blocked(code)) throw new Error('存在待核实的缴库申请');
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

  async function send(input: BatchApplication, replay: boolean) {
    saved.restore();
    if (storageError.value || (replay ? pending.value?.input.requestId !== input.requestId : !!pending.value))
      throw new Error('本地申请记录已变化，请核实原请求');
    saved.save(input, '整批申请结果待核实');
    try {
      const result = await api.submitBatch(input);
      if (!result || 'resultType' in result || result.requestId !== input.requestId || !result.applicationNo?.trim() ||
          !Array.isArray(result.sapDocumentNos) || result.sapDocumentNos.some(no => typeof no !== 'string' || !no.trim()) ||
          typeof result.wmsPendingCreated !== 'boolean' || !Number.isFinite(Date.parse(result.processedTime)))
        throw new Error('整批申请回执不完整，请先核查');
      saved.finish(input.requestId);
      return result.applicationNo;
    } catch (error) {
      // Responses carrying business checkpoints can represent partial SAP execution.
      if (!replay && error instanceof ApiRequestError && error.data == null && [400, 401, 403, 404, 422].includes(error.statusCode)) {
        saved.finish(input.requestId);
      } else saved.failed(error);
      throw error;
    }
  }
  return { pending, storageError, restore: saved.restore, overlaps, checkList, prepare, send };
}
