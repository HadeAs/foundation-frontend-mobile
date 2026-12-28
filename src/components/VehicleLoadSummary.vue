<script setup lang="ts">
import type { useVehicleLoadSummary } from '../composables/useVehicleLoadSummary';
const props = defineProps<{ summary: ReturnType<typeof useVehicleLoadSummary> }>();
const { rows, completed, retry } = props.summary;
</script>

<template>
  <view v-if="rows.length" class="summaries">
    <view v-for="row in rows" :key="row.vehicleCode" class="summary">
      <text class="code">{{ completed ? '上次作业 · ' : '' }}{{ row.vehicleCode }}</text>
      <text v-if="row.result">已绑 {{ row.result.loadedBoxCount }} 箱 · 板件 {{ row.result.totalMaterialQuantity }} · 订单 {{ row.result.orderCount }}</text>
      <text v-else-if="row.error" class="error" role="button" @tap="retry">{{ row.error }} · 重试</text>
      <text v-else>查询装载汇总中…</text>
    </view>
  </view>
</template>

<style scoped>
.summaries { max-height: 140rpx; overflow-y: auto; margin-top: 12rpx; background: #e3f5f4; border-radius: 10rpx; }
.summary { padding: 13rpx 16rpx; display: flex; flex-wrap: wrap; justify-content: space-between; color: #15555c; font-size: 24rpx; overflow-wrap: anywhere; }
.code { font-weight: 600; margin-right: 10rpx; }
.error { color: #b42318; }
</style>
