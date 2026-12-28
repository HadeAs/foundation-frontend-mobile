<script setup lang="ts">
import type { ApplicationObject } from '../services/warehouseApplication';

defineProps<{ row: ApplicationObject; index: number; locked: boolean }>();
const emit = defineEmits<{ details: []; remove: [] }>();
</script>

<template>
  <view class="batch-card">
    <view class="heading">
      <text>第 {{ index + 1 }} 箱</text>
      <button class="delete" :aria-label="'移除料箱 ' + row.object.containerCode" :disabled="locked" @tap="emit('remove')">
        <view class="trash-icon" aria-hidden="true" />
      </button>
    </view>
    <view class="line"><text>料箱编号</text><text class="code">{{ row.object.containerCode }}</text></view>
    <view class="line">
      <text>板件数量</text>
      <view class="actions">
        <text>{{ row.totalMaterialQuantity }} 件</text>
        <button class="link" :disabled="locked" aria-haspopup="dialog"
          :aria-label="row.object.containerCode + ' 箱内物料'" @tap="emit('details')">查看明细 ›</button>
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.batch-card { margin-bottom: 14rpx; background: white; border: 1px solid #cee1e3; border-radius: 10rpx; overflow: hidden; font-size: 26rpx; }
.heading, .line, .actions { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.heading { padding: 4rpx 10rpx 4rpx 16rpx; border-bottom: 1px solid #dfebed; font-weight: 600; font-size: 28rpx; }
.line { padding: 0 16rpx; min-height: 58rpx; }
.line > text:first-child { flex-shrink: 0; color: #748d93; }
.line .code { text-align: right; }
.code, .link { min-width: 0; overflow-wrap: anywhere; }
.link { display: flex; align-items: center; flex-shrink: 0; }
button { background: transparent; border: 0; padding: 0; margin: 0; color: #087779; line-height: 1.4; font-size: 26rpx; min-height: 56rpx; text-align: right; }
button::after { border: 0; }
button[disabled] { opacity: 0.45; }
.delete { width: 56rpx; flex-shrink: 0; display: flex; justify-content: center; align-items: center; }
.trash-icon { width: 20rpx; height: 24rpx; border: 2px solid #bb3535; border-top: 0; position: relative; }
.trash-icon::before { content: ''; position: absolute; left: -6rpx; right: -6rpx; top: -6rpx; border-top: 2px solid #bb3535; }
.trash-icon::after { content: ''; position: absolute; width: 8rpx; left: 3rpx; top: -11rpx; border-top: 2px solid #bb3535; }
</style>
