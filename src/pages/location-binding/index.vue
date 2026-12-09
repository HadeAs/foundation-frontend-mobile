<script setup lang="ts">
import OperationNotice from '../../components/OperationNotice.vue';
import { computed, ref } from 'vue';
import ScanInput from '../../components/ScanInput.vue';
import { useScanPageLifecycle } from '../../composables/useScanPageLifecycle';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { useLocationBinding } from '../../composables/useLocationBinding';

const flow = useLocationBinding();
const { location, container, originalLocation, needsBindingRefresh, retryBindingRefresh, confirmation, confirmingTasks, busy, disabled, scanDisabled, canBind, canRequestUnbind, canCancelTasks,
  relatedTasks, cancellationRecords, notice, notify, clear, scan, requestUnbind, cancel, submit, verifyAndRefresh } = flow;
const input = ref('');
const confirmationTitle = computed(() => confirmingTasks.value ? '确认取消阻塞任务' : originalLocation.value ? '确认解绑原库位' : '确认解绑容器');
const placeholder = computed(() => location.value?.occupied ? '请先解绑当前容器' : container.value ? '已完成录入' :
  location.value ? '扫描或输入载具/箱子编码' : '扫描或输入库位编码');
const locationTypeNames: Record<string, string> = { STORAGE_SLOT: '存储库位', DOCK_POSITION: '接驳位', MACHINE_INLET: '机台入口', MACHINE_OUTLET: '机台出口', CARRIER_PARKING: '载具停放位' };
const taskStatusNames = { QUEUED: '待派送', DISPATCHING: '派送中', ACCEPTED: '调度已受理', RUNNING: '执行中', COMPLETED: '运输已完成', FAILED: '运输失败', CANCELLED: '运输已取消', UNKNOWN: '运输结果未知' };
const cancelStatusNames = { ACCEPTED: '取消处理中', CANCELLED: '取消成功', FAILED: '取消失败', UNKNOWN: '取消结果未知' };
const isActive = useScanPageLifecycle(flow, input);
async function handleScan(value: string) {
  if (!isActive() || scanDisabled.value) return;
  input.value = '';
  await scan(value);
}
usePdaScanner(handleScan);
const { reset: resetKeyboard } = useKeyboardScanner(handleScan, scanDisabled);
function clearPage() { if (!disabled.value) { clear(); input.value = ''; resetKeyboard(); } }
function goBack() { if (!busy.value) uni.navigateBack(); }
</script>

<template>
  <view class="app-page location-page">
    <view class="app-nav">
      <button class="nav-back" :disabled="disabled" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">位置绑定</view><view />
    </view>
    <OperationNotice :text="notice?.text" :error="notice?.error" />
    <view class="scan-top">
      <ScanInput v-model="input" :placeholder="placeholder" :disabled="scanDisabled" show-scan-button compact inline-errors
        @scan="handleScan" @error="notify($event, true)" />
      <view v-if="busy" class="processing" role="status">处理中…</view>
    </view>
    <scroll-view class="content" :scroll-y="!!location" :show-scrollbar="true">
      <view class="content-inner">
        <view v-if="!location" class="card empty">请先扫描库位<view class="empty-hint">查询库位及已绑定容器；空闲库位可绑定载具或箱子</view></view>
        <template v-else>
          <view class="card">
            <view class="card-heading"><text>库位信息</text><text class="tag">{{ needsBindingRefresh ? '待核实' : location.occupied ? '已占用' : '空闲' }}</text></view>
            <view class="info"><text>库位编号</text><text>{{ location.location.locationCode }}</text></view>
            <view class="info"><text>库位名称</text><text>{{ location.location.locationName }}</text></view>
            <view class="info"><text>库位类型</text><text>{{ locationTypeNames[location.location.locationType || ''] || location.location.locationType || '—' }}</text></view>
          </view>
          <view v-if="container" class="card">
            <view class="card-heading"><text>容器信息</text><view class="card-actions">
              <text class="tag" :class="{ 'tag--bound': location.occupied }">{{ location.occupied ? '已绑定' : originalLocation ? '已绑原库位' : '待绑定' }}</text>
              <button v-if="originalLocation" class="refresh danger" :disabled="!canRequestUnbind" @tap="requestUnbind">解绑原库位</button>
              <button v-else-if="needsBindingRefresh" class="refresh" :disabled="disabled" @tap="retryBindingRefresh">刷新绑定信息</button>
            </view></view>
            <view class="info"><text>容器编号</text><text>{{ container.containerCode }}</text></view>
            <view class="info"><text>容器类型</text><text>{{ container.containerType === 'VEHICLE' ? '载具' : '箱子' }}</text></view>
            <template v-if="originalLocation">
              <view class="info"><text>原库位编码</text><text>{{ originalLocation.locationCode }}</text></view>
              <view class="info"><text>原库位名称</text><text>{{ originalLocation.locationName }}</text></view>
            </template>
            <view v-if="location.occupied" class="info"><text>解绑条件</text><text>{{ location.unbindEligibility.allowed ? '当前允许解绑' : '当前不可解绑' }}</text></view>
          </view>
          <view v-else class="card empty">当前库位无绑定容器<view class="empty-hint">{{ location.eligibility.allowed ? '继续扫描载具或箱子进行绑定' : '当前库位不可操作，请清空后重新扫描' }}</view></view>
          <view v-if="location.occupied" class="card task-card">
            <view class="card-heading"><text>阻塞任务 · {{ relatedTasks.length }} 个</text><button class="refresh" :disabled="disabled" @tap="verifyAndRefresh">核实并刷新</button></view>
            <view v-for="task in relatedTasks" :key="task.taskId" class="task-row">
              <view class="task-code">{{ task.taskNo }}</view>
              <view class="secondary">{{ taskStatusNames[task.status] }} · {{ task.settled ? '实物已结算' : '实物未结算' }}</view>
              <view v-if="!task.cancellationEligibility.allowed" class="secondary">{{ task.cancellationEligibility.reason }}</view>
            </view>
            <view v-for="record in cancellationRecords" :key="record.input.requestId" class="task-row">
              <view class="task-code">{{ record.taskNo }} · {{ cancelStatusNames[record.status] }}</view>
              <view class="secondary">{{ record.reason }}</view>
            </view>
            <view class="task-hint">取消成功不代表实物已结算或位置已解绑；核实最新资格后再确认解绑。</view>
          </view>
        </template>
      </view>
    </scroll-view>
    <view class="footer">
      <button :disabled="disabled" @tap="clearPage">清空页面</button>
      <button v-if="location?.occupied" class="danger" :disabled="!canRequestUnbind" @tap="requestUnbind">解绑容器</button>
      <button v-else class="primary" :disabled="!canBind" @tap="submit">确认绑定</button>
    </view>
    <view v-if="confirmation" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" :aria-label="confirmationTitle">
        <view class="modal-title">{{ confirmationTitle }}</view>
        <view class="modal-content">
          <template v-if="confirmingTasks">当前有 {{ relatedTasks.length }} 个阻塞任务。先取消后端允许取消的任务；最终结果、实物及最新解绑资格核实通过后，再确认解绑。
            <view v-for="task in relatedTasks" :key="task.taskId" class="secondary">{{ task.taskNo }} · {{ task.cancellationEligibility.allowed ? '可申请取消' : '暂不可取消' }}</view>
          </template>
          <template v-else-if="originalLocation">确认解除容器 {{ container?.containerCode }} 与原库位 {{ originalLocation.locationCode }} · {{ originalLocation.locationName }} 的绑定关系？</template>
          <template v-else>将解除库位 {{ location?.location.locationCode }} 与{{ container?.containerType === 'VEHICLE' ? '载具' : '箱子' }} {{ container?.containerCode }} 的绑定关系，保留容器内部装载、板件及历史操作记录。</template>
        </view>
        <view class="modal-actions">
          <button :disabled="busy" @tap="cancel">取消</button>
          <button class="danger" :disabled="busy || (confirmingTasks && !canCancelTasks)" @tap="submit">{{ busy ? '处理中…' : confirmingTasks ? '确认取消任务' : '确认解绑' }}</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.location-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); color: #254b54; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
button { margin: 0; padding: 0 8rpx; font-size: 26rpx; height: 76rpx; line-height: 76rpx; background: white; color: #47686f; border: 1px solid #b8d3d6; border-radius: 8rpx; font-weight: 600; }
button::after { border: 0; }
button[disabled] { opacity: 0.45; }
button:focus-visible { outline: 2px solid #0d9496; outline-offset: 2px; }
.nav-back { border: 0; background: transparent; color: white; text-align: left; }
.scan-top { padding: 16rpx 20rpx 0; flex-shrink: 0; }
.content { flex: 1; height: 0; min-height: 0; }
.content-inner { padding: 14rpx 20rpx 0; }
.card { background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; }
.card + .card { margin-top: 14rpx; }
.card-heading { display: flex; justify-content: space-between; align-items: center; padding: 12rpx 16rpx; border-bottom: 1px solid #dfebed; font-size: 28rpx; font-weight: 600; }
.card-actions { display: flex; align-items: center; gap: 12rpx; }
.info { display: flex; justify-content: space-between; gap: 16rpx; padding: 12rpx 16rpx; font-size: 26rpx; }
.info text:first-child { color: #748d93; flex-shrink: 0; }
.info text:last-child { min-width: 0; word-break: break-all; text-align: right; }
.tag { font-size: 22rpx; padding: 4rpx 10rpx; border-radius: 6rpx; color: #087779; background: #e6f6f6; flex-shrink: 0; font-weight: normal; }
.tag--bound { background: #edf2f3; color: #47686f; }
.empty { padding: 52rpx 20rpx; text-align: center; color: #748d93; font-size: 28rpx; }
.empty-hint { margin-top: 16rpx; font-size: 24rpx; }
.processing { font-size: 22rpx; color: #087779; padding-top: 8rpx; }
.footer { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1.35fr; gap: 10rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.danger { color: #bb3535; border-color: #bb3535; }
.modal-mask { position: fixed; inset: 0; background: #173f4866; z-index: 20; display: flex; align-items: center; justify-content: center; padding: 24rpx; }
.modal { background: white; border-radius: 16rpx; width: 100%; max-width: 440px; max-height: 80dvh; padding: 28rpx; display: flex; flex-direction: column; }
.modal-title { font-size: 30rpx; font-weight: 600; }
.modal-content { min-height: 0; overflow-y: auto; font-size: 28rpx; margin: 24rpx 0; line-height: 1.6; word-break: break-word; }
.modal-actions { display: grid; grid-template-columns: 1fr 1.6fr; gap: 14rpx; }
.refresh { height: 56rpx; line-height: 56rpx; font-size: 22rpx; padding: 0 12rpx; flex-shrink: 0; }
.task-row { padding: 12rpx 16rpx; border-bottom: 1px solid #dfebed; }
.task-code { font-size: 26rpx; font-weight: 600; word-break: break-all; }
.secondary, .task-hint { font-size: 24rpx; color: #748d93; line-height: 1.5; word-break: break-word; }
.secondary { margin-top: 6rpx; }
.task-hint { padding: 12rpx 16rpx; }
</style>
