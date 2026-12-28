<script setup lang="ts">
import OperationNotice from '../../components/OperationNotice.vue';
import { ref } from 'vue';
import { onBackPress, onLoad } from '@dcloudio/uni-app';
import TransportReplacement from '../../components/TransportReplacement.vue';
import ScanInput from '../../components/ScanInput.vue';
import { useScanPageLifecycle } from '../../composables/useScanPageLifecycle';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { useWarehouseLogistics } from '../../composables/useWarehouseLogistics';
import MaterialRows from '../../components/MaterialRows.vue';
import LocationCascade from '../../components/LocationCascade.vue';
import { locationPath } from '../../services/logistics';

const flow = useWarehouseLogistics();
const { origin, vehicle, replacement, cancelReplacement, confirmReplacement, loadDetails, pending, needsRefresh, refresh, hint, destination, candidates, choosing, detail, busy, disabled, canSubmit, notice, notify, clear, scan, openChoice, closeChoice, choose, openMaterials, closeMaterials, submit } = flow;
const input = ref('');
const scanRevision = ref(0);
const isActive = useScanPageLifecycle(flow, input);
onLoad(query => {
  if (typeof query?.vehicleCode === 'string' && query.vehicleCode) void scan(query.vehicleCode, true);
});
async function handleScan(value: string) {
  if (!isActive() || disabled.value) return;
  scanRevision.value++;
  input.value = '';
  await scan(value);
}
usePdaScanner(handleScan);
const { reset: resetKeyboard } = useKeyboardScanner(handleScan, disabled);
function clearPage() { if (isActive() && !disabled.value) { clear(); input.value = ''; resetKeyboard(); } }
function goBack() { if (isActive() && !disabled.value) uni.navigateBack(); }
onBackPress(() => {
  if (replacement.value) { cancelReplacement(); return true; }
  if (choosing.value) { closeChoice(); return true; }
  if (detail.value) { closeMaterials(); return true; }
  return busy.value;
});
</script>

<template>
  <view class="app-page application-page">
    <view class="app-nav">
      <button class="nav-back" :disabled="disabled" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">缴库发起</view><view />
    </view>
    <OperationNotice :text="notice?.text" :error="notice?.error" />
    <view class="scan-top">
      <ScanInput :key="scanRevision" v-model="input" :placeholder="hint" :disabled="disabled" show-scan-button compact inline-errors
        @scan="handleScan" @error="notify($event, true)" />
      <view v-if="origin || vehicle" class="card object-card">
        <view class="info vehicle-row">
          <view>起始库位<text v-if="!pending" class="tag">{{ origin ? '可重扫' : '待补扫' }}</text></view>
          <text v-if="origin">{{ origin.locationCode }} · {{ origin.locationName }}</text>
          <text v-else>请补扫起始库位</text>
        </view>
        <view class="info vehicle-row">
          <view>料车<text v-if="!pending" class="tag">{{ vehicle ? '可重扫' : '待补扫' }}</text></view>
          <text v-if="vehicle">{{ vehicle.containerCode }}{{ vehicle.containerName ? ' · ' + vehicle.containerName : '' }}</text>
          <text v-else>请补扫料车</text>
        </view>
        <view v-if="vehicle" class="info"><text>实际内容</text><text>{{ vehicle.contentState === 'EMPTY' ? '已确认空载' : vehicle.contentState === 'LOADED' ? '已确认非空' : '未确认' }}</text></view>
        <view v-if="loadDetails" class="info"><text>关联物料</text><text>{{ loadDetails.totalMaterialQuantity }} 件</text></view>
      </view>
      <view v-if="candidates.length && !needsRefresh" class="card destination-card">
        <view class="card-heading"><text>目标地点</text><text>{{ candidates.length }} 个可选</text></view>
        <button v-if="candidates.length > 1 || !destination" class="choice" :disabled="disabled" @tap="openChoice">
          <text>{{ destination ? locationPath(destination, true) : '请选择目标地点' }}</text><text>{{ destination ? '切换' : '选择' }} ›</text>
        </button>
        <view v-else class="single-destination">{{ locationPath(destination, true) }}</view>
      </view>
      <view v-if="busy" class="processing" role="status">处理中…</view>
      <view v-else-if="pending" class="processing" role="status">任务创建结果待核实，请重试原请求</view>
      <view v-else-if="needsRefresh" class="processing" role="status">请刷新目标后重新选择</view>
      <view v-else-if="origin && !vehicle" class="processing">可预选目标地点，补扫料车后再确认发起</view>
    </view>
    <view class="content">
      <view v-if="!origin" class="card empty">
        {{ vehicle ? '料车尚未绑定库位' : '请先扫描起始库位或料车' }}
        <view class="empty-hint">{{ vehicle ? '补扫起始库位后显示目标地点和关联料箱' : '已绑定时自动带出另一项，未绑定时请补扫' }}</view>
      </view>
      <view v-else-if="loadDetails" class="card list-card">
        <view class="card-heading"><text>关联料箱</text><text>{{ loadDetails.boxes.length }} 箱</text></view>
        <scroll-view :key="loadDetails.object.containerCode + ':' + loadDetails.object.version" class="list-scroll" scroll-y :show-scrollbar="true">
          <view class="box-rows">
            <button v-for="box in loadDetails.boxes" :key="box.boxCode" class="box-row" :disabled="disabled" @tap="openMaterials(box.boxCode)">
              <view class="box-body"><view>{{ box.boxCode }}</view><view class="secondary">{{ box.materialQuantity }} 件物料</view></view>
              <text class="box-action">查看物料 ›</text>
            </button>
            <view v-if="!loadDetails.boxes.length" class="empty">当前对象暂无关联料箱</view>
          </view>
        </scroll-view>
      </view>
    </view>
    <view class="footer">
      <button :disabled="disabled" @tap="clearPage">清空页面</button>
      <button v-if="needsRefresh" class="primary" :disabled="disabled" @tap="refresh">刷新目标</button>
      <button v-else class="primary" :disabled="pending ? busy : !canSubmit" @tap="submit">{{ pending && !busy ? '重试原请求' : '确认发起' }}</button>
    </view>
    <TransportReplacement v-if="replacement" :site="origin?.locationCode || ''" :vehicle="vehicle" :replacement="replacement"
      @cancel="cancelReplacement" @confirm="confirmReplacement" />
    <LocationCascade v-if="choosing" by-storage title="选择目标地点" :locations="candidates" :selected="destination" @confirm="choose" @cancel="closeChoice" />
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
  </view>
</template>

<style scoped lang="scss">
.application-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); color: #254b54; }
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
.info > text:first-child, .vehicle-row > view { color: #748d93; flex-shrink: 0; }
.info > text:last-child { min-width: 0; word-break: break-all; text-align: right; }
.vehicle-row .tag { margin-left: 12rpx; }
.tag { font-size: 22rpx; padding: 4rpx 10rpx; border-radius: 6rpx; color: #087779; background: #e6f6f6; flex-shrink: 0; font-weight: normal; }
.empty { padding: 52rpx 20rpx; text-align: center; color: #748d93; font-size: 28rpx; }
.empty-hint { margin-top: 16rpx; font-size: 24rpx; }
.processing { font-size: 22rpx; color: #087779; padding-top: 8rpx; }
.footer { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1.35fr; gap: 10rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.modal-mask { position: fixed; inset: 0; background: #173f4866; z-index: 20; display: flex; align-items: center; justify-content: center; padding: 24rpx; }
.modal { background: white; border-radius: 16rpx; width: 100%; max-width: 440px; padding: 28rpx; }
.modal-title { font-size: 30rpx; font-weight: 600; }
.list-card { display: flex; flex-direction: column; min-height: 0; max-height: 100%; flex: 1; }
.list-card > .card-heading { flex-shrink: 0; }
.list-scroll { flex: 1; height: 0; min-height: 0; }
.box-rows { padding: 0 16rpx; }
.box-row { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; height: auto; line-height: 1.4; padding: 20rpx 0; border: 0; border-bottom: 1px solid #dfebed; border-radius: 0; text-align: left; font-size: 28rpx; color: #254b54; font-weight: normal; }
.box-row:last-child { border-bottom: 0; }
.box-body { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.secondary { font-size: 24rpx; color: #748d93; margin-top: 6rpx; }
.box-action { flex-shrink: 0; color: #087779; font-size: 24rpx; }
.detail-modal { display: flex; flex-direction: column; padding: 0; max-height: 80vh; max-height: 80dvh; overflow: hidden; }
.detail-heading { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 16rpx; padding: 20rpx; border-bottom: 1px solid #dfebed; }
.detail-summary { min-width: 0; font-size: 24rpx; color: #748d93; text-align: right; overflow-wrap: anywhere; }
.detail-heading .modal-title { flex-shrink: 0; }
.detail-scroll { max-height: 48vh; max-height: 48dvh; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.detail-footer { flex-shrink: 0; padding: 20rpx; }
.choice { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; width: calc(100% - 32rpx); margin: 12rpx 16rpx; padding: 12rpx; height: auto; min-height: 76rpx; line-height: 1.4; text-align: left; color: #254b54; }
.choice text:first-child { min-width: 0; overflow-wrap: anywhere; }
.choice text:last-child { flex-shrink: 0; color: #087779; }
.single-destination { padding: 16rpx; font-size: 28rpx; overflow-wrap: anywhere; }
</style>
