<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onBackPress, onLoad } from '@dcloudio/uni-app';
import OperationNotice from '../../components/OperationNotice.vue';
import ScanInput from '../../components/ScanInput.vue';
import { useScanPageLifecycle } from '../../composables/useScanPageLifecycle';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { useLogisticsCreation } from '../../composables/useLogisticsCreation';

const flow = useLogisticsCreation();
const {
  vehicle, site, paired, shipment, setShipment, hint, replacement, pending, issue, notice, busy, disabled,
  candidates, visible, floors, expandedFloor, search, filter, toggleFloor, notify, clear, scan,
  cancelReplacement, confirmReplacement, submit, retry, preselected, needsRefresh, refresh
} = flow;
const input = ref('');
const scanRevision = ref(0);
const isActive = useScanPageLifecycle(flow, input);
const prompt = computed(() => {
  if (shipment.value && vehicle.value && shipment.value.vehicleCode !== vehicle.value.containerCode)
    return `当前料车与发货料车 ${shipment.value.vehicleCode} 不同，本次运输不关联原发货单`;
  return '';
});

async function handleScan(value: string) {
  if (!isActive() || disabled.value) return;
  // Discard deferred input events from the previous code when scans arrive in quick succession.
  scanRevision.value++;
  input.value = '';
  await scan(value);
}
usePdaScanner(handleScan);
const { reset: resetKeyboard } = useKeyboardScanner(handleScan, disabled);
function resetInput() { input.value = ''; resetKeyboard(); }
watch(vehicle, value => { if (!value) resetInput(); });
function clearPage() {
  if (!disabled.value) { clear(); resetInput(); }
}
function updateSearch(event: Event) {
  filter((event as CustomEvent<{ value: string }>).detail?.value ?? (event.target as HTMLInputElement).value);
}
onLoad((query) => {
  if (typeof query?.scanCode === 'string' && typeof query.shippingNo === 'string') {
    setShipment(query.scanCode, query.shippingNo);
  }
});
function goBack() { if (!busy.value && !replacement.value) uni.navigateBack(); }
onBackPress(() => {
  if (replacement.value) { cancelReplacement(); return true; }
  return busy.value;
});
</script>

<template>
  <view class="app-page task-page">
    <view class="app-nav">
      <button class="nav-back" :disabled="busy || !!replacement" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">发起物流任务</view><view />
    </view>
    <OperationNotice :class="{ 'success-notice': notice && !notice.error }" :text="notice?.text" :error="notice?.error" />
    <view class="content">
      <ScanInput :key="scanRevision" v-model="input" :placeholder="busy ? '处理中…' : hint" :disabled="disabled" show-scan-button compact inline-errors
        @scan="handleScan" @error="notify($event, true)" />
      <view class="card source">
        <view class="info">
          <view>起始库位</view>
          <text :class="{ vacant: !site }">{{ site || '待扫描' }}</text>
        </view>
        <view class="info">
          <view>料车<text v-if="paired && !pending" class="tag">可重扫</text></view>
          <text :class="{ vacant: !vehicle }">{{ vehicle?.containerCode || (site ? '待补扫' : '待识别') }}</text>
        </view>
        <view v-if="shipment && !vehicle" class="info">
          <view>发货料车</view><text>{{ shipment.vehicleCode }}</text>
        </view>
        <view v-if="prompt" class="prompt">{{ prompt }}</view>
      </view>
      <view class="heading">
        <text>{{ needsRefresh ? '请刷新目标' : site && !vehicle ? '可预选目标，补扫料车后再发起' : '选择目标地标后立即发起运输' }}</text>
        <text v-if="candidates.length">共 {{ visible.length }} 个</text>
      </view>
      <view v-if="pending" class="card status" role="status">
        <view>任务创建结果待核实</view>
        <view>目标地标 {{ pending.destinationLocationCode }}，请重试原请求。</view>
      </view>
      <view v-else-if="issue" class="card status" role="status">
        <view>运输任务未创建</view><view>{{ issue }}</view>
      </view>
      <view v-else-if="candidates.length" class="card targets">
        <view class="search">
          <view class="search-icon" aria-hidden="true" />
          <input :value="search" :disabled="disabled" placeholder="搜索功能区、地标名称或编码"
            aria-label="搜索目标地标" confirm-type="search" @input="updateSearch" />
          <button v-if="search" class="clear-search" :disabled="disabled" aria-label="清除搜索" @tap="filter('')">×</button>
        </view>
        <scroll-view :key="expandedFloor + ':' + search" class="list" scroll-y :show-scrollbar="true">
          <view v-if="!visible.length" class="empty">未找到匹配的目标地标</view>
          <view v-for="floor in floors" :key="floor.code">
            <button class="floor" :disabled="disabled" :aria-expanded="expandedFloor === floor.code" @tap="toggleFloor(floor.code)">
              <view class="arrow" :class="{ open: expandedFloor === floor.code }" />
              <text>{{ floor.name }}</text><text>{{ floor.count }} 个</text>
            </button>
            <template v-if="expandedFloor === floor.code">
              <view v-for="storage in floor.storages" :key="storage.code">
                <view class="storage-heading"><text>{{ storage.name }}</text><text>{{ storage.items.length }} 个</text></view>
                <button v-for="target in storage.items" :key="target.locationCode" class="target" :class="{ selected: preselected === target }"
                  :disabled="disabled" @tap="submit(target)">
                  <view><view>{{ target.locationName }}</view><view class="meta">{{ target.locationCode }}</view></view>
                  <text v-if="preselected === target" class="tag">已预选</text>
                  <text v-if="paired">发起运输 ›</text><text v-else-if="preselected !== target">预选 ›</text>
                </button>
              </view>
            </template>
          </view>
        </scroll-view>
      </view>
      <view v-else class="card empty">
        <view>{{ busy ? '处理中…' : hint }}</view>
        <view v-if="!busy" class="empty-hint">扫描库位后显示可达目标，未带出料车时请补扫</view>
      </view>
    </view>
    <view class="footer">
      <button v-if="pending" class="primary" :disabled="busy" @tap="retry">重试原请求</button>
      <button v-else :disabled="disabled" @tap="clearPage">清空页面</button>
      <button v-if="needsRefresh" class="primary" :disabled="disabled" @tap="refresh">刷新目标</button>
    </view>
    <view v-if="replacement" class="shade" @touchmove.stop.prevent>
      <view class="dialog card" role="dialog" aria-modal="true" aria-label="是否更换料车">
        <view class="title">是否更换料车？</view>
        <view class="body">
          <view class="info"><text>起始库位</text><text>{{ site }}</text></view>
          <view class="info"><text>当前料车</text><text>{{ vehicle?.containerCode }}</text></view>
          <view class="info"><text>新料车</text><text>{{ replacement.containerCode }}</text></view>
          <view class="explain">确认后更新本次料车和可选目标，发起运输时才处理车位关系。</view>
        </view>
        <view class="actions">
          <button @tap="cancelReplacement">取消</button>
          <button class="primary" @tap="confirmReplacement">确认更换</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.task-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); color: #254b54; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
button { margin: 0; padding: 0 8rpx; font-size: 26rpx; height: 76rpx; line-height: 76rpx; background: white; color: #47686f; border: 1px solid #b8d3d6; border-radius: 8rpx; font-weight: 600; }
button::after { border: 0; }
button[disabled] { opacity: 0.55; }
button:focus-visible { outline: 2px solid #0d9496; outline-offset: -2px; }
.nav-back { border: 0; background: transparent; color: white; text-align: left; }
.success-notice { pointer-events: none; }
.content { flex: 1; height: 0; min-height: 0; padding: 16rpx 20rpx 0; display: flex; flex-direction: column; gap: 14rpx; }
.content > * { flex-shrink: 0; }
.card { background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; }
.source { padding: 6rpx 18rpx; }
.info { display: flex; align-items: center; gap: 12rpx; color: #507075; font-size: 26rpx; min-height: 62rpx; }
.info > :first-child { flex-shrink: 0; }
.info > :last-child { margin-left: auto; text-align: right; overflow-wrap: anywhere; font-size: 28rpx; font-weight: 600; color: #183f45; }
.info > .vacant { font-weight: 400; color: #728b90; font-size: 26rpx; }
.source .info + .info, .prompt { border-top: 1px solid #e4eeee; }
.tag { font-size: 22rpx; padding: 5rpx 12rpx; margin-left: 10rpx; border-radius: 22rpx; color: #087779; background: #e6f6f6; }
.prompt { padding: 12rpx 0; color: #82500a; font-size: 26rpx; }
.heading { display: flex; align-items: center; justify-content: space-between; color: #076f71; font-weight: 600; font-size: 26rpx; }
.heading text + text { flex-shrink: 0; color: #527378; font-size: 24rpx; font-weight: 400; }
.empty { padding: 46rpx 20rpx; text-align: center; color: #748d93; font-size: 26rpx; }
.empty-hint { margin-top: 16rpx; font-size: 24rpx; }
.status { padding: 20rpx; font-size: 26rpx; line-height: 1.6; overflow-y: auto; overflow-wrap: anywhere; flex-shrink: 1; }
.status view:first-child { font-weight: 600; margin-bottom: 6rpx; }
// Give the WebView a bounded scroll viewport, independent of the number of targets.
.content > .targets { display: flex; flex-direction: column; flex: 1; height: 0; min-height: 0; }
.search { display: flex; align-items: center; height: 74rpx; flex-shrink: 0; gap: 16rpx; padding: 0 18rpx; border-bottom: 1px solid #dbe9e8; }
.search input { flex: 1; min-width: 0; height: 100%; font-size: 28rpx; }
.search-icon { width: 22rpx; height: 22rpx; border: 3rpx solid #57767b; border-radius: 50%; position: relative; }
.search-icon::after { content: ''; position: absolute; right: -9rpx; bottom: -5rpx; width: 12rpx; height: 3rpx; background: #57767b; transform: rotate(45deg); }
.clear-search { height: 64rpx; width: 64rpx; font-size: 36rpx; border: 0; line-height: 64rpx; }
.list { flex: 1; height: 0; min-height: 0; }
.floor, .target { display: flex; align-items: center; text-align: left; gap: 14rpx; width: 100%; height: auto; min-height: 70rpx; line-height: 1.4; padding: 10rpx 20rpx; border: 0; border-bottom: 1px solid #dfebed; border-radius: 0; overflow-wrap: anywhere; }
.floor { color: #325a60; background: #edf6f5; }
.floor text:last-child { margin-left: auto; font-size: 24rpx; font-weight: 400; flex-shrink: 0; }
.arrow { width: 12rpx; height: 12rpx; border: solid #507075; border-width: 0 2rpx 2rpx 0; transform: rotate(-45deg); }
.arrow.open { transform: rotate(45deg) translateY(-3rpx); }
.storage-heading { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; font-size: 25rpx; font-weight: 600; color: #087779; padding: 12rpx 20rpx; background: #f7fbfb; border-bottom: 1px solid #e5eeee; overflow-wrap: anywhere; }
.storage-heading text:last-child { flex-shrink: 0; font-size: 22rpx; color: #527378; font-weight: 400; }
.target { min-height: 100rpx; justify-content: space-between; font-size: 28rpx; color: #183f45; }
.targets .target[disabled] { background: #f6f9f9; color: #47686f; opacity: 1; }
.target.selected { background: #e6f6f6; box-shadow: inset 6rpx 0 #0d9496; }
.target > view { min-width: 0; margin-right: auto; }
.target > text { flex-shrink: 0; color: #087779; font-size: 24rpx; }
.meta { color: #536f75; font-size: 24rpx; font-weight: 400; margin-top: 4rpx; }
.footer, .actions { flex-shrink: 0; display: flex; gap: 12rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.footer button, .actions button { flex: 1; }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.shade { position: fixed; inset: 0; z-index: 50; background: #163b4166; display: flex; align-items: center; justify-content: center; }
.dialog { width: calc(100% - 44rpx); max-height: 80vh; display: flex; flex-direction: column; border-radius: 20rpx; }
.title { font-size: 28rpx; font-weight: 600; padding: 18rpx 20rpx; border-bottom: 1px solid #dfebed; }
.body { padding: 12rpx 20rpx; overflow-y: auto; }
.body .info { min-height: 44rpx; font-size: 24rpx; }
.body .info text:last-child { font-size: 24rpx; }
.explain { margin: 20rpx 0 8rpx; font-size: 26rpx; }
</style>
