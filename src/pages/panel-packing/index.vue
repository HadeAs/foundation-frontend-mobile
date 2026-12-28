<script setup lang="ts">
import OperationNotice from '../../components/OperationNotice.vue';
import { onUnmounted, ref, watch } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import ScanInput from '../../components/ScanInput.vue';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { usePanelPacking } from '../../composables/usePanelPacking';

const { box, review, pending, mixed, busy, disabled, notice, canJoint, canSubmit, notify, clear, pause, resume, dispose,
  transferPreview, transferUncertain, needsRefresh, cancelTransfer, confirmTransfer, refreshTarget,
  scan, keepBindings, unbindAll, getJoint, remove, submit, cancelMixed, continueMixed } = usePanelPacking();
const input = ref('');
let active = false;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

async function handleScan(value: string) {
  if (!active || disabled.value) return;
  input.value = '';
  await scan(value);
}
usePdaScanner(handleScan);

const { reset: resetKeyboard } = useKeyboardScanner(handleScan, disabled);
function clearPage() {
  if (disabled.value) return;
  clear();
  input.value = '';
  resetKeyboard();
}
function goBack() { if (!busy.value) uni.navigateBack(); }
function scheduleNotice() {
  clearTimeout(noticeTimer);
  if (active && notice.value) noticeTimer = setTimeout(() => { notice.value = null; }, notice.value.error ? 6500 : 2500);
}
watch(notice, scheduleNotice);
onShow(() => {
  active = true;
  resume();
  scheduleNotice();
});
onHide(() => {
  active = false;
  pause();
  clearTimeout(noticeTimer);
  input.value = '';
  resetKeyboard();
});
onUnmounted(() => {
  active = false;
  clearTimeout(noticeTimer);
  dispose();
});
</script>

<template>
  <view class="app-page packing-page">
    <view class="app-nav">
      <button class="nav-back" :disabled="busy" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">板件扫码绑箱</view>
      <view />
    </view>
    <OperationNotice :text="notice?.text" :error="notice?.error" />
    <view class="packing-top">
      <ScanInput v-model="input" :placeholder="box ? '扫描或输入物料唯一码' : '扫描或输入箱码'"
        :disabled="disabled || needsRefresh" show-scan-button compact inline-errors @scan="handleScan" @error="notify($event, true)" />
      <view v-if="box" class="card box-card">
        <view class="card-heading"><text>箱信息</text><text class="tag">已识别</text></view>
        <view class="info"><text>箱子编号</text><text>{{ box.box.containerCode }}</text></view>
        <view class="counts"><text>已绑定 {{ box.totalQuantity }} 件</text><text>本次待绑定 {{ pending.length }} 件</text></view>
      </view>
      <view v-if="busy" class="processing" role="status">处理中…</view>
    </view>
    <scroll-view class="material-list" :scroll-y="!!(box?.bindings.length || pending.length)" :show-scrollbar="true">
      <view v-if="!box" class="empty">请先扫描箱码</view>
      <view v-else-if="!box.bindings.length && !pending.length" class="empty">请扫描物料唯一码</view>
      <view v-for="item in box?.bindings || []" :key="item.id" class="card material-card">
        <view class="material-heading"><text>{{ item.panelCode || item.materialCode }}</text><text class="tag tag--bound">已绑定</text></view>
        <view class="secondary">{{ item.materialCode }} · {{ item.materialName || '—' }}</view>
        <view class="secondary">订单 {{ item.orderNo }}</view>
        <view v-if="item.bindingMode === 'BY_ORDER'" class="secondary">数量 {{ item.quantity }}<text v-if="item.unit"> {{ item.unit }}</text></view>
      </view>
      <view v-for="item in pending" :key="item.panelCode" class="card material-card">
        <view class="material-heading">
          <text>{{ item.panelCode }}</text>
          <text v-if="item.currentBoxCode" class="tag tag--transfer">待转箱</text>
          <text v-else class="tag">新增</text>
          <button class="delete" :aria-label="`删除 ${item.panelCode}`" :disabled="disabled" @tap="remove(item.panelCode)">
            <view class="trash-icon" aria-hidden="true" />
          </button>
        </view>
        <view class="secondary">{{ item.materialCode }} · {{ item.materialName || '—' }}</view>
        <view v-if="item.currentBoxCode" class="origin">原箱 {{ item.currentBoxCode }}</view>
        <view class="secondary">订单 {{ item.orderNo }}</view>
      </view>
    </scroll-view>
    <view class="footer">
      <button :disabled="disabled" @tap="clearPage">清空页面</button>
      <button :disabled="disabled || !canJoint" @tap="getJoint">获取拼板</button>
      <button v-if="needsRefresh" class="primary" :disabled="disabled" @tap="refreshTarget">重查目标箱</button>
      <button v-else class="primary" :disabled="!canSubmit" @tap="submit">确认装箱</button>
    </view>
    <view v-if="transferPreview" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="转箱确认">
        <view class="modal-title">确认转箱到 {{ transferPreview.boxCode }}？</view>
        <view class="modal-content transfer-list">
          <view>{{ transferPreview.message }}</view>
          <view v-for="item in transferPreview.items" :key="item.panelCode" class="transfer-item">
            <view>{{ item.panelCode }}</view>
            <view :class="item.fromBoxCode ? 'origin' : 'secondary'">{{ item.fromBoxCode ? item.fromBoxCode + ' → ' : '新增至 ' }}{{ transferPreview.boxCode }}</view>
          </view>
        </view>
        <view class="transfer-count">本次转入 {{ transferPreview.moving }} 件，新增 {{ transferPreview.items.length - transferPreview.moving }} 件。原箱其他板件保持不变。</view>
        <view v-if="transferPreview.mixed" class="warning">混装箱仅用于缴库，不参与生产配送</view>
        <view v-if="transferUncertain" class="warning">确认结果待核实，请使用原请求重试</view>
        <view class="modal-actions">
          <button :disabled="busy || transferUncertain" @tap="cancelTransfer">取消</button>
          <button class="primary" :disabled="busy" @tap="confirmTransfer">{{ busy ? '提交中…' : transferUncertain ? '重试原确认' : transferPreview.mixed ? '确认转箱并混料' : '确认转箱' }}</button>
        </view>
      </view>
    </view>
    <view v-if="mixed" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="混料确认">
        <view class="modal-title">混料确认</view>
        <view class="modal-content">{{ mixed.confirmation.message }}</view>
        <view class="modal-actions">
          <button :disabled="busy" @tap="cancelMixed">取消</button>
          <button class="primary" :disabled="busy" @tap="continueMixed">{{ busy ? '提交中…' : '继续装箱' }}</button>
        </view>
      </view>
    </view>
    <view v-if="review" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="一键解绑确认">
        <view class="modal-title">一键解绑确认</view>
        <view class="modal-content">当前箱子已绑定 {{ review.totalQuantity }} 个物料，是否需要一键解绑？</view>
        <view class="modal-actions">
          <button :disabled="busy" @tap="keepBindings">否</button>
          <button class="danger" :disabled="busy" @tap="unbindAll">{{ busy ? '解绑中…' : '是，一键解绑' }}</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.packing-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); color: #254b54; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
button { margin: 0; padding: 0 8rpx; font-size: 26rpx; height: 76rpx; line-height: 76rpx; background: white; color: #47686f; border: 1px solid #b8d3d6; border-radius: 8rpx; font-weight: 600; }
button::after { border: 0; }
button[disabled] { opacity: 0.45; }
button:focus-visible { outline: 2px solid #0d9496; outline-offset: 2px; }
.nav-back { border: 0; background: transparent; color: white; text-align: left; }
.packing-top { padding: 16rpx 20rpx 0; flex-shrink: 0; }
.card { background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; }
.box-card { margin-top: 14rpx; }
.card-heading { display: flex; justify-content: space-between; align-items: center; padding: 12rpx 16rpx; border-bottom: 1px solid #dfebed; font-size: 28rpx; font-weight: 600; }
.info { display: flex; justify-content: space-between; gap: 16rpx; padding: 12rpx 16rpx; font-size: 26rpx; }
.info text:first-child { color: #748d93; flex-shrink: 0; }
.info text:last-child { word-break: break-all; text-align: right; }
.counts { display: flex; flex-wrap: wrap; gap: 8rpx 20rpx; padding: 0 16rpx 14rpx; font-size: 24rpx; }
.material-list { flex: 1; height: 0; min-height: 0; padding: 14rpx 20rpx 0; }
.material-card { padding: 14rpx 16rpx; margin-bottom: 12rpx; }
.material-heading { display: flex; align-items: center; gap: 10rpx; font-size: 28rpx; font-weight: 600; }
.material-heading > text:first-child { flex: 1; min-width: 0; word-break: break-all; }
.secondary { margin-top: 6rpx; font-size: 24rpx; color: #748d93; word-break: break-word; }
.tag { font-size: 22rpx; padding: 4rpx 10rpx; border-radius: 6rpx; color: #087779; background: #e6f6f6; flex-shrink: 0; font-weight: normal; }
.tag--transfer, .warning { color: #934909; background: #fff1dd; }
.origin { margin-top: 6rpx; color: #934909; font-size: 24rpx; word-break: break-all; }
.tag--bound { color: #52686d; background: #edf1f2; }
.delete { height: 56rpx; width: 56rpx; padding: 0; flex-shrink: 0; border: 0; display: flex; justify-content: center; align-items: center; }
.trash-icon { width: 20rpx; height: 24rpx; border: 2px solid #bb3535; border-top: 0; position: relative; }
.trash-icon::before { content: ''; position: absolute; left: -6rpx; right: -6rpx; top: -6rpx; border-top: 2px solid #bb3535; }
.trash-icon::after { content: ''; position: absolute; width: 8rpx; left: 3rpx; top: -11rpx; border-top: 2px solid #bb3535; }
.empty { padding: 52rpx 20rpx; text-align: center; color: #748d93; font-size: 28rpx; }
.processing { font-size: 22rpx; color: #087779; padding-top: 8rpx; }
.footer { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.modal-mask { position: fixed; inset: 0; background: #173f4866; z-index: 20; display: flex; align-items: center; justify-content: center; padding: 24rpx; }
.modal { background: white; border-radius: 16rpx; width: 100%; max-width: 440px; max-height: 80vh; max-height: 80dvh; padding: 28rpx; display: flex; flex-direction: column; }
.modal-title { word-break: break-all; font-size: 30rpx; font-weight: 600; }
.modal-content { min-height: 0; overflow-y: auto; word-break: break-word; font-size: 28rpx; margin: 24rpx 0; line-height: 1.6; }
.transfer-list { word-break: break-all; margin: 16rpx 0; }
.transfer-item { padding: 12rpx 0; border-bottom: 1px solid #dfebed; font-weight: 600; }
.transfer-item > view:last-child { font-weight: 400; }
.transfer-count, .warning { font-size: 24rpx; margin-bottom: 16rpx; line-height: 1.5; }
.warning { padding: 12rpx; font-weight: 600; }
.modal-actions { display: grid; grid-template-columns: 1fr 1.6fr; gap: 14rpx; }
.danger { color: #bb3535; border-color: #bb3535; }
</style>
