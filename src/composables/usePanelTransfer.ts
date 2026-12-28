import { ref, shallowRef } from 'vue';
import { getCurrentApiBaseUrl, getCurrentUser } from '../services/auth';
import { ApiRequestError, requestId } from '../services/nariRequest';
import {
  panelPackingApi, type PackingBox, type Panel, type PanelTransferConfirmation,
  type PanelTransferDraft, type PanelTransferItem, type PanelTransferPreview
} from '../services/panelPacking';

function operatorScope() {
  const user = getCurrentUser();
  return JSON.stringify([getCurrentApiBaseUrl(), user?.userId, user?.account]);
}

function matches(items: PanelTransferItem[], draft: PanelTransferDraft) {
  return Array.isArray(items) && items.length === draft.items.length && items.every((item, index) =>
    item?.panelCode === draft.items[index].panelCode && item.fromBoxCode === draft.items[index].fromBoxCode);
}

function validPreview(result: PanelTransferPreview, draft: PanelTransferDraft) {
  return result.version === draft.version && matches(result.items, draft) && typeof result.mixed === 'boolean' &&
    typeof result.message === 'string' && !!result.message.trim() &&
    typeof result.confirmationToken === 'string' && !!result.confirmationToken.trim() && result.confirmationToken.length <= 2048;
}

export function usePanelTransfer() {
  // Keep the credential and both idempotent requests in this page instance only.
  const preview = shallowRef<Pick<PanelTransferPreview, 'boxCode' | 'items' | 'message' | 'mixed'> & { moving: number } | null>(null);
  const needsRefresh = ref(false);
  const uncertain = ref(false);
  let scope = '';
  let draft: PanelTransferDraft | null = null;
  let token = '';
  let confirmation: PanelTransferConfirmation | null = null;

  function reset() {
    draft = null;
    token = '';
    confirmation = null;
    scope = '';
    preview.value = null;
    uncertain.value = false;
    needsRefresh.value = false;
  }

  function checkScope() {
    if (!draft || scope === operatorScope()) return true;
    reset();
    return false;
  }

  async function send(box: PackingBox, panels: Panel[], confirm: boolean, current: () => boolean) {
    const items = panels.map(({ panelCode, currentBoxCode }) =>
      currentBoxCode ? { panelCode, fromBoxCode: currentBoxCode } : { panelCode });
    if (!checkScope()) throw new Error('登录信息已变化，请重新核对并预览');
    if (draft && (draft.boxCode !== box.containerCode || draft.version !== box.version || !matches(items, draft))) {
      reset();
      throw new Error('目标箱或清单已变化，请重新预览');
    }
    if (confirm) {
      if (!draft || !preview.value || !token) throw new Error('请重新预览转箱清单');
      confirmation ??= { ...draft, requestId: requestId(), confirmTransfer: true, confirmMixed: preview.value.mixed, confirmationToken: token };
    } else if (!draft) {
      scope = operatorScope();
      draft = { requestId: requestId(), boxCode: box.containerCode, version: box.version, items };
    }
    const input = confirmation || draft;
    function valid() {
      if (!current() || (confirmation || draft) !== input) return false;
      if (!checkScope()) throw new Error('登录信息已变化，请重新扫描核实');
      return true;
    }
    let result;
    try {
      result = await panelPackingApi.transfer(input);
    } catch (error) {
      if (!valid()) return;
      if (error instanceof ApiRequestError) {
        const status = error.statusCode;
        if ([404, 405, 501].includes(status)) {
          reset();
          throw new Error('转箱功能暂不可用，已保留清单，请联系管理员');
        }
        if (status >= 400 && status < 500 && status !== 408) {
          reset();
          needsRefresh.value = status === 409;
          throw new Error(status === 409 ? error.message + '，请重查目标箱并核对原箱后重新预览' : error.message);
        }
      }
      uncertain.value = confirm;
      const detail = error instanceof Error && error.message !== 'ok' ? error.message : '转箱功能暂不可用';
      throw new Error(detail + (confirm ? '，结果待核实，请重试原确认' : '，请重试原预览'));
    }
    if (!valid()) return;
    if (result?.requestId === input.requestId && result.boxCode === input.boxCode) {
      if (!confirm && result.resultType === 'CONFIRMATION_REQUIRED' && validPreview(result, input)) {
        token = result.confirmationToken;
        const { boxCode, items, message, mixed } = result;
        preview.value = { boxCode, items, message, mixed, moving: items.filter(item => item.fromBoxCode).length };
        return;
      }
      if (confirm && result.resultType === 'SUCCESS' && result.affectedCount === input.items.length &&
          Number.isSafeInteger(result.version) && result.version > input.version &&
          Number.isSafeInteger(result.materialQuantity) && result.materialQuantity >= result.affectedCount) {
        reset();
        return result;
      }
    }
    if (!confirm) reset();
    uncertain.value = confirm;
    throw new Error(confirm ? '转箱功能暂不可用，确认回执异常，请核实或重试原确认' : '转箱功能暂不可用，预览信息异常，请重新核对');
  }

  return { preview, needsRefresh, uncertain, checkScope, reset, send };
}
