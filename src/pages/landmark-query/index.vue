<script setup lang="ts">
import { onUnmounted, ref, shallowRef } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import OperationNotice from '../../components/OperationNotice.vue';
import { groupLandmarks, readLandmarks, type LandmarkGroup, type LandmarkStatus } from '../../services/landmarkQuery';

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
let active = false;
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

async function load(clear: boolean) {
  if (!active) return;
  const generation = ++revision;
  const current = () => active && generation === revision;
  const selectedFloor = floor.value;
  const scope = scopes[scopeIndex.value].value;
  if (clear) { groups.value = []; total.value = null; }
  loading.value = true; error.value = ''; notice.value = ''; clearTimeout(timer);
  try {
    const rows = await readLandmarks(scope, selectedFloor, current);
    if (!current()) return;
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
    notice.value = error.value; timer = setTimeout(() => { notice.value = ''; }, 6500);
  } finally {
    if (current()) { loading.value = false; refreshing.value = false; }
  }
}
function selectFloor(value: number) {
  if (!active || floor.value === value) return;
  floor.value = value; refreshing.value = false; void load(true);
}
function selectScope(event: { detail: { value: number | string } }) {
  const index = Number(event.detail.value);
  if (!active || !Number.isInteger(index) || !scopes[index] || scopeIndex.value === index) return;
  scopeIndex.value = index; refreshing.value = false; void load(true);
}
function refresh() {
  if (!active || loading.value) return;
  refreshing.value = true; void load(false);
}
function pause() {
  active = false; revision++; clearTimeout(timer); notice.value = ''; refreshing.value = false; loading.value = false;
}
function goBack() { uni.navigateBack({ delta: 1 }); }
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
    <OperationNotice :text="notice" error />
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
          <view v-for="row in group.rows" :key="row.locationId" class="tile" :class="'state-' + row.status">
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
</style>
