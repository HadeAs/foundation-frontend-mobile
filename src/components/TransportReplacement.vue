<script setup lang="ts">
import type { LocationContainer } from '../services/locationBinding';

defineProps<{
  site: string;
  vehicle: LocationContainer | null;
  replacement: { site: string; vehicle: LocationContainer | null; changingSite: boolean };
}>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();
</script>

<template>
  <view class="shade" @touchmove.stop.prevent>
    <view class="dialog card" role="dialog" aria-modal="true" :aria-label="replacement.changingSite ? '是否更换起始库位' : '是否更换料车'">
      <view class="title">{{ replacement.changingSite ? '是否更换起始库位？' : '是否更换料车？' }}</view>
      <view class="body">
        <view v-if="replacement.changingSite" class="info"><text>原起始库位</text><text>{{ site }}</text></view>
        <view class="info"><text>{{ replacement.changingSite ? '新起始库位' : '起始库位' }}</text><text>{{ replacement.site || '待补扫' }}</text></view>
        <view v-if="vehicle && vehicle.containerCode !== replacement.vehicle?.containerCode" class="info"><text>当前料车</text><text>{{ vehicle.containerCode }}</text></view>
        <view class="info"><text>{{ replacement.vehicle?.containerCode === vehicle?.containerCode ? '料车' : '新料车' }}</text><text>{{ replacement.vehicle?.containerCode || '待补扫' }}</text></view>
        <view class="explain">确认后仅更新本次运输信息，发起运输时才由后端处理车位关系。</view>
      </view>
      <view class="actions">
        <button @tap="emit('cancel')">取消</button>
        <button class="primary" @tap="emit('confirm')">确认更换</button>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
button { margin: 0; padding: 0 8rpx; font-size: 26rpx; height: 76rpx; line-height: 76rpx; background: white; color: #47686f; border: 1px solid #b8d3d6; border-radius: 8rpx; font-weight: 600; }
button::after { border: 0; }
button:focus-visible { outline: 2px solid #0d9496; outline-offset: -2px; }
.card { background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; }
.info { display: flex; align-items: center; gap: 12rpx; color: #507075; font-size: 26rpx; min-height: 62rpx; }
.info > :first-child { flex-shrink: 0; }
.info > :last-child { margin-left: auto; text-align: right; overflow-wrap: anywhere; font-size: 28rpx; font-weight: 600; color: #183f45; }
.actions { flex-shrink: 0; display: flex; gap: 12rpx; padding: 14rpx 20rpx calc(14rpx + env(safe-area-inset-bottom)); }
.actions button { flex: 1; }
.primary { color: white; background: #0d9496; border-color: #0d9496; }
.shade { position: fixed; inset: 0; z-index: 50; background: #163b4166; display: flex; align-items: center; justify-content: center; }
.dialog { width: calc(100% - 44rpx); max-height: 80vh; display: flex; flex-direction: column; border-radius: 20rpx; }
.title { font-size: 28rpx; font-weight: 600; padding: 18rpx 20rpx; border-bottom: 1px solid #dfebed; }
.body { padding: 12rpx 20rpx; overflow-y: auto; }
.body .info { min-height: 44rpx; font-size: 24rpx; }
.body .info text:last-child { font-size: 24rpx; }
.explain { margin: 20rpx 0 8rpx; font-size: 26rpx; }
</style>
