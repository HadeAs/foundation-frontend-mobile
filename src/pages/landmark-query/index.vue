<script setup lang="ts">
import { onUnmounted, ref, shallowRef } from 'vue';
import { onBackPress, onHide, onShow } from '@dcloudio/uni-app';
import OperationNotice from '../../components/OperationNotice.vue';
import { ApiRequestError, requestId } from '../../services/nariRequest';
import { canReleaseLandmark, groupLandmarks, landmarkQueryApi, readLandmarks,
  type Landmark, type LandmarkGroup, type LandmarkStatus, type LandmarkUnbindRequest } from '../../services/landmarkQuery';

const scopes = [{ name: '全部地标', value: 'ALL' }, { name: '斯坦德潜伏车地标', value: 'STANDARD' }] as const;
const floors = ['一楼', '二楼', '三楼', '四楼'];
const statusNames: Record<LandmarkStatus, string> = { FREE: '空闲', OCCUPIED: '占用', RESERVED: '预占', UNKNOWN: '未知' };
const scopeIndex = ref(0);
const floor = ref(1);
const groups = shallowRef<LandmarkGroup[]>([]);
const total = ref<number | null>(null);
const loading = ref(false);
const refreshing = ref(false);
const error = ref('');
const notice = ref('');
const noticeError = ref(false);
interface ReleaseConfirmation {
  input: LandmarkUnbindRequest;
  locationName?: string;
  containerCode: string;
  uncertain?: string;
}
const floorReady = ref(false);
const selected = shallowRef<ReleaseConfirmation | null>(null);
const submitting = ref(false);
// 关闭结果不明的弹窗后，再次点选同一绑定仍沿用原请求。
const pendingReleases = new Map<string, ReleaseConfirmation>();
let active = false;
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function notify(text: string, failed = true) {
  clearTimeout(timer);
  notice.value = text;
  noticeError.value = failed;
  timer = setTimeout(() => { notice.value = ''; }, failed ? 6500 : 2200);
}
async function load(clear: boolean, released = false) {
  if (!active || selected.value) return;
  const generation = ++revision;
  const current = () => active && generation === revision;
  const selectedFloor = floor.value;
  const scope = scopes[scopeIndex.value].value;
  if (clear) { groups.value = []; total.value = null; }
  floorReady.value = false;
  loading.value = true; error.value = ''; notice.value = ''; clearTimeout(timer);
  try {
    const rows = await readLandmarks(scope, selectedFloor, current);
    if (!current()) return;
    floorReady.value = true;
    total.value = rows.length;
    groups.value = rows.length ? [{ code: '', name: '', rows }] : [];
    if (rows.length) {
      try {
        const grouped = await groupLandmarks(rows, scope, selectedFloor, current);
        if (current()) groups.value = grouped;
      } catch (cause) {
        throw new Error('区域分组加载失败，已按楼层展示。' + (cause instanceof Error ? cause.message : '请重试'));
      }
    }
  } catch (cause) {
    if (!current()) return;
    error.value = cause instanceof Error ? cause.message : '地标查询失败，请重试';
    notify(released ? '库位已释放，刷新失败：' + error.value : error.value);
  } finally {
    if (current()) { loading.value = false; refreshing.value = false; }
  }
}
function selectFloor(value: number) {
  if (!active || selected.value || floor.value === value) return;
  floor.value = value; refreshing.value = false; void load(true);
}
function selectScope(event: { detail: { value: number | string } }) {
  const index = Number(event.detail.value);
  if (!active || selected.value || !Number.isInteger(index) || !scopes[index] || scopeIndex.value === index) return;
  scopeIndex.value = index; refreshing.value = false; void load(true);
}
function refresh() {
  if (!active || selected.value || loading.value) return;
  refreshing.value = true; void load(false);
}
function askRelease(row: Landmark) {
  if (!active || !floorReady.value || selected.value || !canReleaseLandmark(row)) return;
  clearTimeout(timer);
  notice.value = '';
  const { locationCode, locationName, containerCode, bindingVersion } = row;
  const previous = pendingReleases.get(locationCode);
  if (previous?.input.bindingVersion === bindingVersion && previous.containerCode === containerCode) {
    selected.value = previous;
    return;
  }
  pendingReleases.delete(locationCode);
  selected.value = { locationName, containerCode, input: { locationCode, bindingVersion, requestId: requestId() } };
}
function closeRelease() {
  if (submitting.value) return;
  const refreshNeeded = selected.value?.uncertain;
  selected.value = null;
  if (refreshNeeded) void load(false);
}
async function confirmRelease() {
  const snapshot = selected.value;
  if (!active || !snapshot || submitting.value) return;
  const { input } = snapshot;
  submitting.value = true;
  let failure = '';
  try {
    const receipt = await landmarkQueryApi.unbindByLocation(input);
    if (!receipt || receipt.requestId !== input.requestId || receipt.affectedCount !== 1 ||
        typeof receipt.processedTime !== 'string' || !Number.isFinite(Date.parse(receipt.processedTime))) {
      throw new Error('释放回执不完整或不一致，请核实后重试原请求');
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '释放结果未知，请核实后重试原请求';
    if (!(cause instanceof ApiRequestError) || cause.statusCode < 400 || cause.statusCode >= 500 || cause.statusCode === 408) {
      const pending = { ...snapshot, uncertain: message };
      pendingReleases.set(input.locationCode, pending);
      selected.value = pending;
      return;
    }
    failure = cause.statusCode === 409 ? message + '，请核对刷新后的库位并重新确认' : message;
  } finally {
    submitting.value = false;
  }
  pendingReleases.delete(input.locationCode);
  selected.value = null;
  if (!active) return;
  void load(false, !failure);
  notify(failure || '库位释放成功', !!failure);
}
function pause() {
  active = false; revision++; clearTimeout(timer); notice.value = ''; refreshing.value = false; loading.value = false;
  if (selected.value && !submitting.value && !selected.value.uncertain) closeRelease();
}
function goBack() { if (!selected.value) uni.navigateBack({ delta: 1 }); }
onBackPress(() => {
  if (!selected.value) return false;
  closeRelease();
  return true;
});
onShow(() => { active = true; void load(false); });
onHide(pause);
onUnmounted(pause);
</script>

<template>
  <view class="app-page landmark-page">
    <view class="app-nav">
      <button class="nav-back" @tap="goBack">‹ 返回</button>
      <view class="app-nav__title">地标查询</view>
      <button class="refresh" aria-label="刷新地标" :disabled="loading" @tap="refresh">↻</button>
    </view>
    <OperationNotice :text="notice" :error="noticeError" />
    <view class="floors" role="group" aria-label="楼层">
      <button v-for="(label, i) in floors" :key="label" :class="{ selected: floor === i + 1 }" :aria-pressed="floor === i + 1" @tap="selectFloor(i + 1)">{{ label }}</button>
    </view>
    <view class="tools">
      <picker :range="scopes" range-key="name" :value="scopeIndex" @change="selectScope">
        <view class="scope" role="button" aria-label="地标范围">{{ scopes[scopeIndex].name }}　⌄</view>
      </picker>
      <text v-if="total !== null" class="total">共 {{ total }} 个</text>
    </view>
    <scroll-view :key="floor + '-' + scopeIndex" class="list" scroll-y refresher-enabled :refresher-triggered="refreshing" @refresherrefresh="refresh">
      <view v-for="group in groups" :key="group.code" class="area">
        <view class="heading">{{ floors[floor - 1] }}<text v-if="group.name"> / {{ group.name }}</text></view>
        <view class="grid">
          <view v-for="row in group.rows" :key="row.locationId" class="tile" :class="'state-' + row.status"
            :role="floorReady && canReleaseLandmark(row) ? 'button' : undefined" :tabindex="floorReady && canReleaseLandmark(row) ? 0 : undefined"
            :aria-label="floorReady && canReleaseLandmark(row) ? '释放占用库位 ' + row.locationCode + '，绑定容器 ' + row.containerCode : undefined"
            @tap="askRelease(row)" @keydown.enter="askRelease(row)" @keydown.space.prevent="askRelease(row)">
            <text class="tile-status">{{ statusNames[row.status] || '未知' }}</text>
            <view class="tile-info">
              <text v-if="row.locationName" class="name">{{ row.locationName }}</text>
              <text class="code">{{ row.locationCode }}</text>
            </view>
          </view>
        </view>
      </view>
      <view v-if="!loading && !error && total === 0" class="list-state">暂无地标</view>
    </scroll-view>
    <view v-if="loading || error" class="list-state" role="status">
      <text v-if="loading">{{ refreshing ? '刷新中…' : '加载中…' }}</text>
      <button v-else @tap="refresh">加载失败，点击重试</button>
    </view>
    <view class="legend" aria-label="状态图例">
      <view v-for="(name, state) in statusNames" :key="state" :class="'state-' + state"><text class="dot" />{{ name }}</view>
    </view>
    <view v-if="selected" class="modal-mask">
      <view class="modal" role="dialog" aria-modal="true" aria-label="释放库位">
        <view class="modal-title">{{ selected.uncertain ? '库位释放结果待核实' : '是否要释放当前库位？' }}</view>
        <view class="modal-content">
          <view>库位：{{ selected.input.locationCode }} {{ selected.locationName }}</view>
          <view>绑定容器：{{ selected.containerCode }}</view>
          <view v-if="selected.uncertain && !submitting" class="reason">{{ selected.uncertain }}</view>
        </view>
        <view class="modal-actions">
          <button class="cancel" :disabled="submitting" @tap="closeRelease">{{ selected.uncertain ? '关闭' : '否' }}</button>
          <button class="danger" :disabled="submitting" @tap="confirmRelease">{{ submitting ? '释放中…' : selected.uncertain ? '重试原请求' : '是' }}</button>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.landmark-page { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; padding-top: var(--status-bar-height, 0px); background: white; color: #254b54; }
.app-nav { flex-shrink: 0; height: 88rpx; grid-template-columns: 104rpx 1fr 104rpx; padding: 0 16rpx; gap: 0; }
.app-nav__title { font-size: 32rpx; }
button { margin: 0; padding: 0; background: transparent; color: inherit; font-size: 26rpx; border-radius: 0; }
button::after { border: 0; }
.nav-back { text-align: left; color: white; font-weight: 600; }
.refresh { justify-self: end; width: 76rpx; line-height: 76rpx; color: white; font-size: 46rpx; }
.floors { display: grid; flex-shrink: 0; grid-template-columns: repeat(4, minmax(0, 1fr)); border-bottom: 1px solid #d9e6e5; }
.floors button { position: relative; min-height: 80rpx; line-height: 80rpx; color: #506c70; }
.floors .selected { color: #087577; font-weight: 700; }
.floors .selected::before { content: ''; position: absolute; bottom: 0; left: 24%; right: 24%; height: 6rpx; background: #0d9496; border-radius: 4rpx; }
.tools { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; padding: 8rpx 18rpx; border-bottom: 1px solid #e5ecec; }
.scope { padding: 0 8rpx; font-size: 26rpx; line-height: 64rpx; }
.total, .list-state { color: #506c70; font-size: 24rpx; }
.list { flex: 1; height: 0; min-height: 0; }
.area { margin: 0 16rpx 16rpx; }
.heading { padding: 22rpx 0 12rpx; font-size: 26rpx; font-weight: 600; color: #36575c; }
.grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12rpx; }
.tile, .legend { --fill: #e2e6e6; --ink: #384745; --strip: #5c6b69; }
.state-FREE { --fill: #b5e5c3; --ink: #123e26; --strip: #23704a; }
.state-OCCUPIED { --fill: #f7d675; --ink: #483608; --strip: #80590b; }
.state-RESERVED { --fill: #c1dfef; --ink: #183e54; --strip: #346782; }
.tile { min-height: 100rpx; display: grid; grid-template-columns: 28rpx minmax(0, 1fr); overflow: hidden; border-radius: 10rpx; background: var(--fill); color: var(--ink); }
.tile-status { display: flex; align-items: center; justify-content: center; writing-mode: vertical-rl; font-size: 20rpx; letter-spacing: 2rpx; color: white; background: var(--strip); }
.tile-info { display: flex; flex-direction: column; justify-content: center; gap: 4rpx; padding: 8rpx; overflow-wrap: anywhere; }
.name { font-size: 24rpx; font-weight: 600; line-height: 1.35; }
.code { font-size: 22rpx; line-height: 1.25; font-variant-numeric: tabular-nums; }
.list-state { text-align: center; padding: 8rpx; }
.list-state button { color: #087577; }
.legend { display: flex; flex-shrink: 0; align-items: center; flex-wrap: wrap; gap: 20rpx; padding: 16rpx 18rpx calc(16rpx + env(safe-area-inset-bottom)); border-top: 1px solid #d9e6e5; font-size: 22rpx; color: #405c60; }
.legend > view { display: flex; align-items: center; gap: 8rpx; }
.dot { width: 18rpx; height: 18rpx; border-radius: 50%; background: var(--fill); border: 1px solid var(--strip); }
.tile[role="button"] { cursor: pointer; }
.tile[role="button"] .tile-status { position: relative; padding-bottom: 16rpx; }
.tile[role="button"] .tile-status::after { content: ''; position: absolute; bottom: 12rpx; left: 50%; width: 8rpx; height: 8rpx; border-top: 1px solid; border-right: 1px solid; transform: translateX(-70%) rotate(45deg); }
.modal-mask { position: fixed; inset: 0; background: #173f4866; z-index: 40; display: flex; align-items: center; justify-content: center; padding: 24rpx; }
.modal { background: white; border-radius: 16rpx; width: 100%; max-width: 440px; max-height: 80dvh; padding: 28rpx; display: flex; flex-direction: column; }
.modal-title { font-size: 30rpx; font-weight: 600; }
.modal-content { min-height: 0; overflow-y: auto; font-size: 28rpx; margin: 24rpx 0; line-height: 1.6; overflow-wrap: anywhere; }
.modal-actions { display: grid; grid-template-columns: 1fr 1.6fr; gap: 14rpx; }
.modal-actions button { line-height: 72rpx; border-radius: 8rpx; border: 1px solid #aacccd; color: #36575c; }
.reason, .modal-actions .danger { color: #c53131; border-color: #db4141; }
.modal-actions button[disabled] { color: #819092; border-color: #bfc9ca; background: #edf1f1; }
</style>
