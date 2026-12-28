<script setup lang="ts">
import ReceivingVehicleRelease from '../../components/ReceivingVehicleRelease.vue';
import OperationNotice from '../../components/OperationNotice.vue';
import PendingSubmission from '../../components/PendingSubmission.vue';
import { computed, ref } from 'vue';
import { onBackPress, onLoad } from '@dcloudio/uni-app';
import ScanInput from '../../components/ScanInput.vue';
import { useScanPageLifecycle } from '../../composables/useScanPageLifecycle';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { useReceiving } from '../../composables/useReceiving';
import MaterialRows from '../../components/MaterialRows.vue';

const flow = useReceiving();
const { release, pending, pendingConfirmation, storageError, application, review, canReview, checkPending, closeReview, acknowledgeReview, result: object, showBoxes, materials, detail, confirmingClear, selection, chooseApplication, closeSelection, retiredRequest, remark, busy, disabled, canReceive, canClearWms, notice, notify, clear, resume, scan, openMaterials, closeMaterials, askClearWms, cancelClearWms, submit } = flow;
const displayedPending = computed(() => pendingConfirmation.value || pending.value);
const batch = computed(() => pendingConfirmation.value?.input.batch);
const retryHint = computed(() => {
  if (retiredRequest.value) return '旧版整单请求不能直接重发，请查询原申请并核实处理结果。';
  if (pendingConfirmation.value?.input.conflict) return '请重新查询并核对原申请。结果待核查时请保留原请求。';
  const ids = pendingConfirmation.value?.input.pendingBoxDetailIds;
  if (ids) return `本次接收 ${ids.length} 箱，重试将沿用原申请版本及全部待收箱。`;
  if (!batch.value) return;
  const { position, total } = batch.value;
  return `已接收 ${position - 1}/${total} 箱。重试仅核实当前箱。` + (position < total ? '剩余箱请重新扫描。' : '');
});
const confirmLabel = computed(() => {
  if (batch.value && busy.value) return `接收中（${batch.value.position}/${batch.value.total}）`;
  if (retiredRequest.value) return '原请求待核实';
  if (pendingConfirmation.value) return '重试接收';
  return application.value ? `确认接收（${application.value.pendingBoxCount} 箱）` : '确认接收';
});
const boxStates = { PENDING: '待接收', RECEIVED: '已接收', NOT_SHELVED: '不予上架' };
const direct = computed(() => !pending.value && !object.value?.task?.taskId && !pendingConfirmation.value?.input.taskId);
const location = computed(() => object.value?.task?.location);
const contentStateNames = { UNKNOWN: '未确认', EMPTY: '已确认空载', LOADED: '已确认非空' };
const input = ref('');
const isActive = useScanPageLifecycle(flow, input);
onLoad(query => {
  if (typeof query?.applicationId === 'string' && typeof query.scanCode === 'string') {
    void scan(query.scanCode, query.applicationId);
  }
});
async function handleScan(value: string) {
  if (!isActive() || disabled.value) return;
  input.value = '';
  await scan(value.trim());
}
usePdaScanner(handleScan);
const { reset: resetKeyboard } = useKeyboardScanner(handleScan, disabled);
function clearPage() { if (!disabled.value) { clear(); input.value = ''; resetKeyboard(); } }
function goBack() { if (!busy.value) uni.navigateBack(); }
onBackPress(() => {
  if (selection.value) { closeSelection(); return true; }
  if (review.value) { closeReview(); return true; }
  return release.writing.value;
});
</script>

<template>
  <view class="app-page receiving-page">
    <view class="app-nav">
      <button class="nav-back" :disabled="busy || !!detail || confirmingClear || !!selection || !!review" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">缴库接收</view><view />
    </view>
    <OperationNotice :text="notice?.text" :error="notice?.error" />
    <view class="scan-top">
      <ScanInput v-model="input" placeholder="扫描箱码或载具码" :disabled="disabled" show-scan-button compact inline-errors
        @scan="handleScan" @error="notify($event, true)" />
      <view v-if="application" class="card object-card">
        <view class="card-heading"><text>接收信息</text><text class="tag">按单接收</text></view>
        <view class="info"><text>申请单号</text><text>{{ application.task.applicationNo || '—' }}</text></view>
        <view class="info"><text>{{ application.object.containerType === 'BOX' ? '扫描箱码' : '扫描车码' }}</text><text>{{ application.object.containerCode }}</text></view>
        <view class="info"><text>待接收料箱</text><text>{{ application.pendingBoxCount }} / {{ application.task.totalBoxCount }} 箱</text></view>
        <view class="info"><text>待接收物料</text><text>{{ application.pendingMaterialQuantity }} / {{ application.totalMaterialQuantity }} 件</text></view>
      </view>
      <view v-else-if="object" class="card object-card">
        <view class="card-heading"><text>接收信息</text><text class="tag">{{ object.object.containerType === 'VEHICLE' ? '载具' : '料箱' }}</text></view>
        <view class="info"><text>任务号</text><text>{{ object.task?.taskNo || '—' }}</text></view>
        <view class="info"><text>对象编号</text><text>{{ object.object.containerCode }}</text></view>
        <view class="info"><text>来源位置</text><text>{{ location ? location.locationCode + ' · ' + location.locationName : '—' }}</text></view>
        <view v-if="batch" class="info"><text>本次进度</text><text>已接收 {{ batch.position - 1 }}/{{ batch.total }} 箱</text></view>
        <view v-else-if="object.task" class="info"><text>接收状态</text><text>{{ object.task.statusName }} · 实收 {{ object.task.receivedBoxCount }}/{{ object.task.totalBoxCount }} 箱</text></view>
        <view class="info"><text>实际内容</text><text>{{ contentStateNames[object.object.contentState || 'UNKNOWN'] }}</text></view>
        <view class="info"><text>关联物料</text><text>{{ object.totalMaterialQuantity }} 件</text></view>
      </view>
      <view v-if="busy" class="processing" role="status">处理中…</view>
    </view>
    <view class="content">
      <template v-if="storageError || (displayedPending && !busy)">
        <PendingSubmission :code="displayedPending?.input.object.containerCode" :request-id="displayedPending?.input.requestId"
          :hint="retryHint" :reason="displayedPending?.reason" :storage-error="storageError" :busy="busy" @reload="resume" />
        <button v-if="canReview" class="recheck" @tap="checkPending">重新查询</button>
      </template>
      <view v-else-if="application" class="card list-card">
        <view v-if="application.object.containerType === 'VEHICLE'" class="vehicle-hint">本单可能包含车外料箱，请逐箱核对实物</view>
        <view class="card-heading"><text>申请料箱</text><text>共 {{ application.task.totalBoxCount }} 箱</text></view>
        <scroll-view class="list-scroll" scroll-y :show-scrollbar="true">
          <view class="box-rows">
            <view v-if="!application.task.eligibility.allowed" class="blocked">{{ application.task.eligibility.reason || '当前申请不可接收' }}</view>
            <button v-for="box in application.boxes" :key="box.warehouseRecordBoxId" class="box-row" :disabled="disabled" @tap="openMaterials(box.boxCode)">
              <view class="box-body">
                <view>{{ box.boxCode }}<text v-if="application.object.containerType === 'BOX' && application.object.containerCode === box.boxCode" class="tag scanned">已扫</text></view>
                <view class="secondary"><text :class="{ 'pending-status': box.status === 'PENDING' }">{{ boxStates[box.status] }}</text> · {{ box.materialQuantity }} 件物料</view>
              </view>
              <text class="box-action">查看物料 ›</text>
            </button>
          </view>
        </scroll-view>
      </view>
      <view v-else-if="!object" class="card empty">请扫描箱子或载具<view class="empty-hint">查询当前待接收范围</view>
      </view>
      <view v-else-if="!object.task" class="card empty">当前{{ object.object.containerType === 'BOX' ? '箱子' : '载具' }}无接收任务<view class="empty-hint">请核对编码或扫描其他容器</view></view>
      <view v-else class="card list-card">
        <view class="card-heading"><text>{{ showBoxes ? '本次接收料箱' : '箱内物料' }}</text><text>{{ showBoxes ? object.boxes.length + ' 箱' : object.totalMaterialQuantity + ' 件' }}</text></view>
        <scroll-view class="list-scroll" scroll-y :show-scrollbar="true">
          <view v-if="showBoxes" class="box-rows">
            <button v-for="box in object.boxes" :key="box.boxCode" class="box-row" :disabled="disabled" @tap="openMaterials(box.boxCode)">
              <view class="box-body">
                <view>{{ box.boxCode }}</view>
                <view class="secondary">{{ box.materialQuantity }} 件物料</view>
              </view>
              <text class="box-action">查看物料 ›</text>
            </button>
          </view>
          <MaterialRows v-else-if="materials.length" :materials="materials" show-batch />
          <view v-else class="empty">本次接收范围暂无物料明细</view>
        </scroll-view>
      </view>
    </view>
    <view class="bottom">
      <textarea v-if="application || object?.task" v-model="remark" class="remark-input" placeholder="接收备注（可选，最多500字）" :maxlength="500" :disabled="disabled" />
      <view class="footer" :class="{ 'footer--direct': direct }">
        <button :disabled="disabled" @tap="clearPage">清空页面</button>
        <button v-if="!direct" class="danger" :disabled="!canClearWms" @tap="askClearWms">{{ pending ? '重试原清理请求' : '清空WMS历史' }}</button>
        <button class="primary" :disabled="!canReceive" @tap="submit()">{{ confirmLabel }}</button>
      </view>
    </view>
    <view v-if="selection" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="选择缴库申请">
        <view class="modal-title">选择缴库申请</view>
        <view class="choice-hint">{{ selection.object.containerCode }} 匹配到 {{ selection.choices.length }} 张申请，请选择一张核对</view>
        <scroll-view scroll-y class="choices">
          <button v-for="item in selection.choices" :key="item.applicationId" class="choice" @tap="chooseApplication(item.applicationId)">
            <text>{{ item.applicationNo }}</text><text>›</text>
          </button>
        </scroll-view>
        <button @tap="closeSelection">取消</button>
      </view>
    </view>
    <view v-if="review" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="核实原接收请求">
        <view class="modal-title">核实原接收请求</view>
        <view class="modal-content">请求标识 {{ review.requestId }}。{{ review.summary }}。当前范围不能证明原请求是否成功。请按请求标识核实后台处理结果，只有确认原请求已结束后才能清除本地记录。此操作不会提交接收。</view>
        <view class="modal-actions">
          <button @tap="closeReview">保留请求</button>
          <button class="danger" @tap="acknowledgeReview">已核实，清除记录</button>
        </view>
      </view>
    </view>
    <view v-if="confirmingClear" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="清空WMS历史">
        <view class="modal-title">清空WMS历史</view>
        <view v-if="pending" class="modal-content">确认重试 {{ pending.input.object.containerCode }} 的原清理请求？保留原任务、范围及版本，由后端核实处理结果。清理按箱码及状态100执行，可能影响同箱其他申请的绑定。</view>
        <view v-else class="modal-content">确认清理 {{ object?.object.containerCode }} 本次范围内料箱的 WMS 历史绑定？清理按箱码及状态100执行，可能影响同箱其他申请的绑定。此操作不会确认接收，历史追溯记录仍保留。</view>
        <view class="modal-actions">
          <button :disabled="busy" @tap="cancelClearWms">取消</button>
          <button class="danger" :disabled="busy" @tap="submit(true)">确认清空</button>
        </view>
      </view>
    </view>
    <view v-if="detail" class="modal-mask">
      <view class="modal detail-modal" role="dialog" aria-modal="true" aria-label="箱内物料">
        <view class="detail-heading"><text class="modal-title">箱内物料</text><text class="detail-summary">{{ detail.box.containerCode }} · {{ detail.totalQuantity }} 件</text></view>
        <view class="detail-scroll">
          <MaterialRows v-if="detail.materials.length" :materials="detail.materials" show-batch />
          <view v-else class="empty">当前箱子暂无物料</view>
        </view>
        <view class="detail-footer"><button @tap="closeMaterials">关闭</button></view>
      </view>
    </view>
    <ReceivingVehicleRelease :flow="release" />
  </view>
</template>

<style scoped lang="scss">
.receiving-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); color: #254b54; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
button { margin: 0; padding: 0 8rpx; font-size: 26rpx; height: 76rpx; line-height: 76rpx; background: white; color: #47686f; border: 1px solid #b8d3d6; border-radius: 8rpx; font-weight: 600; }
button::after { border: 0; }
button[disabled] { opacity: 0.45; }
button:focus-visible { outline: 2px solid #0d9496; outline-offset: 2px; }
.nav-back { border: 0; background: transparent; color: white; text-align: left; }
.scan-top { padding: 16rpx 20rpx 0; flex-shrink: 0; }
.content { flex: 1; height: 0; min-height: 0; padding: 14rpx 20rpx 0; display: flex; flex-direction: column; }
.object-card { margin-top: 14rpx; }
.card { background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; }
.card + .card { margin-top: 14rpx; }
.card-heading { display: flex; justify-content: space-between; align-items: center; padding: 12rpx 16rpx; border-bottom: 1px solid #dfebed; font-size: 28rpx; font-weight: 600; }
.info { display: flex; justify-content: space-between; gap: 16rpx; padding: 12rpx 16rpx; font-size: 26rpx; }
.info text:first-child { color: #748d93; flex-shrink: 0; }
.info text:last-child { min-width: 0; word-break: break-all; text-align: right; }
.tag { font-size: 22rpx; padding: 4rpx 10rpx; border-radius: 6rpx; color: #087779; background: #e6f6f6; flex-shrink: 0; font-weight: normal; }
.scanned { display: inline-block; margin-left: 10rpx; vertical-align: middle; }
.pending-status { color: #087779; font-weight: 600; }
.vehicle-hint { flex-shrink: 0; padding: 12rpx 16rpx; color: #83510b; background: #fff7e6; font-size: 24rpx; }
.choice-hint { color: #47686f; font-size: 25rpx; margin-top: 12rpx; overflow-wrap: anywhere; }
.choices { min-height: 0; max-height: 44vh; margin: 18rpx 0; }
.choice { display: flex; align-items: center; justify-content: space-between; text-align: left; color: #087779; gap: 12rpx; border: 0; border-bottom: 1px solid #dfebed; border-radius: 0; height: auto; min-height: 88rpx; line-height: 1.4; }
.choice text:first-child { overflow-wrap: anywhere; min-width: 0; }
.recheck { flex-shrink: 0; }
.blocked { padding: 12rpx 0; font-size: 24rpx; color: #a32626; overflow-wrap: anywhere; }
.empty { padding: 52rpx 20rpx; text-align: center; color: #748d93; font-size: 28rpx; }
.empty-hint { margin-top: 16rpx; font-size: 24rpx; }
.processing { font-size: 22rpx; color: #087779; padding-top: 8rpx; }
.bottom { flex-shrink: 0; }
.remark-input { width: calc(100% - 40rpx); height: 76rpx; margin: 14rpx 20rpx 0; padding: 12rpx 16rpx; font-size: 24rpx; line-height: 1.4; color: #254b54; background: white; border: 1px solid #b8d3d6; border-radius: 8rpx; box-sizing: border-box; }
.footer { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1.25fr 1fr; gap: 10rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.footer--direct { grid-template-columns: 1fr 1.35fr; }
.footer button { min-width: 0; padding: 0 4rpx; font-size: 24rpx; white-space: nowrap; }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.danger { color: #bb3535; border-color: #bb3535; }
.modal-mask { position: fixed; inset: 0; background: #173f4866; z-index: 20; display: flex; align-items: center; justify-content: center; padding: 24rpx; }
.modal { background: white; border-radius: 16rpx; width: 100%; max-width: 440px; max-height: 80dvh; padding: 28rpx; display: flex; flex-direction: column; }
.modal-title { font-size: 30rpx; font-weight: 600; }
.modal-content { min-height: 0; overflow-y: auto; font-size: 28rpx; margin: 24rpx 0; line-height: 1.6; word-break: break-word; }
.modal-actions { display: grid; grid-template-columns: 1fr 1.6fr; gap: 14rpx; }
.list-card { display: flex; flex-direction: column; min-height: 0; max-height: 100%; flex: 1; }
.list-card > .card-heading { flex-shrink: 0; }
.list-scroll { flex: 1; height: 0; min-height: 0; }
.box-rows { padding: 0 16rpx; }
.box-row { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; height: auto; line-height: 1.4; padding: 20rpx 0; border: 0; border-bottom: 1px solid #dfebed; border-radius: 0; text-align: left; font-size: 28rpx; color: #254b54; font-weight: normal; }
.box-row:last-child { border-bottom: 0; }
.box-body { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.secondary { font-size: 24rpx; color: #748d93; margin-top: 6rpx; }
.box-action { flex-shrink: 0; color: #087779; font-size: 24rpx; }
.detail-modal { display: flex; flex-direction: column; padding: 0; max-height: 80vh; overflow: hidden; }
.detail-heading { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 16rpx; padding: 20rpx; border-bottom: 1px solid #dfebed; }
.detail-summary { min-width: 0; font-size: 24rpx; color: #748d93; text-align: right; overflow-wrap: anywhere; }
.detail-heading .modal-title { flex-shrink: 0; }
.detail-scroll { max-height: 48vh; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.detail-footer { flex-shrink: 0; padding: 20rpx; }
</style>
