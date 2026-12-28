<script setup lang="ts">
import { ref, shallowRef } from 'vue';
import OperationNotice from '../../components/OperationNotice.vue';
import ScanInput from '../../components/ScanInput.vue';
import { useKeyboardScanner } from '../../composables/useKeyboardScanner';
import { usePdaScanner } from '../../composables/usePdaScanner';
import { useScanPageLifecycle } from '../../composables/useScanPageLifecycle';
import { containerDetailsApi, type BoxDetails } from '../../services/containerDetails';

const states = { UNKNOWN: '未确认', EMPTY: '已确认空载', LOADED: '已确认非空' };
const box = shallowRef<BoxDetails>();
const input = ref('');
const busy = ref(false);
const notice = ref<{ text: string; error: boolean } | null>(null);
let revision = 0;
function clear() {
  revision++;
  input.value = '';
  box.value = undefined;
  busy.value = false;
  notice.value = null;
  reset();
}
const active = useScanPageLifecycle({ notice, pause() {}, resume() {}, dispose: clear }, input);
function fail(text: string) { notice.value = { text, error: true }; }
async function scan(value: string) {
  if (!active()) return;
  clear();
  const id = revision;
  const code = value.trim();
  if (!code || code.length > 128) return fail('请扫描有效料箱编码');
  busy.value = true;
  try {
    const result = await containerDetailsApi.box(code);
    if (id === revision) box.value = result;
  } catch (error) {
    if (id === revision) fail(error instanceof Error ? error.message : '料箱查询失败');
  } finally { if (id === revision) busy.value = false; }
}
usePdaScanner(scan);
const { reset } = useKeyboardScanner(scan, ref(false));
function back() { uni.navigateBack(); }
</script>

<template>
  <view class="app-page query">
    <view class="app-nav"><button class="nav-back" @tap="back">‹ 返回</button><view class="app-nav__title">料箱查询</view><view /></view>
    <OperationNotice :text="notice?.text" :error="notice?.error" />
    <view class="top">
      <ScanInput v-model="input" placeholder="扫描或输入料箱编码" show-scan-button compact inline-errors @scan="scan" @error="fail" />
      <view v-if="box" class="card">
        <view class="title"><text>{{ box.boxCode }}</text><text>{{ states[box.contentState] }}</text></view>
        <view class="row"><text>用途</text>{{ box.runtimeUsage === 'FIXTURE' ? '治具' : '物料' }}</view>
        <view class="row"><text>所属料车</text>{{ box.vehicleCode || '未装车' }}</view>
        <view class="row"><text>位置</text>{{ box.locationCode ? [box.locationCode, box.locationName].filter(Boolean).join(' · ') : '位置待核实' }}</view>
        <view class="title"><text>板件 {{ box.totalQuantity }} 件</text><text>订单 {{ box.orderCount }} 个</text></view>
      </view>
      <view v-else class="card empty">{{ busy ? '正在查询…' : '请扫描料箱查看明细' }}</view>
    </view>
    <scroll-view v-if="box" :key="box.boxCode" class="list" scroll-y>
      <view v-if="!box.bindings.length" class="empty">暂无绑定明细</view>
      <view v-for="(line, index) in box.bindings" :key="index" class="card">
        <view class="title"><text>{{ line.bindingMode === 'BY_ORDER' ? '按订单绑定' : line.panelCode }}</text><text>{{ line.quantity }} 件</text></view>
        <view>{{ line.materialCode }} · {{ line.materialName || '—' }}</view>
        <view>订单 {{ line.orderNo || '—' }}</view>
      </view>
    </scroll-view>
    <button class="clear" @tap="clear">清空页面</button>
  </view>
</template>

<style scoped>
.query { display: flex; flex-direction: column; height: 100vh; height: 100dvh; padding-top: var(--status-bar-height, 0px); overflow: hidden; font-size: 25rpx; background: #f2f8f8; color: #41646b; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
.nav-back { margin: 0; padding: 0 8rpx; font-size: 26rpx; color: white; background: transparent; text-align: left; font-weight: 600; }
button::after { border: 0; }
.top { padding: 16rpx 20rpx 0; }
.card, .clear { background: white; border: 1px solid #c9dedf; border-radius: 10rpx; }
.card { margin-top: 14rpx; padding: 12rpx 16rpx; line-height: 1.65; overflow-wrap: anywhere; }
.row, .title { display: flex; justify-content: space-between; gap: 14rpx; color: #183f46; }
.row text, .title text:last-child { flex: none; color: #507279; }
.title { font-weight: 600; font-size: 27rpx; }
.title text:last-child { color: #007c7c; }
.list { flex: 1; min-height: 0; height: 0; }
.list .card { margin: 14rpx 20rpx 0; }
.empty { text-align: center; padding: 44rpx 0; }
.clear { margin: auto 20rpx 16rpx; color: #41646b; font-size: 26rpx; line-height: 72rpx; }
.list + .clear { margin-top: 14rpx; }
</style>
