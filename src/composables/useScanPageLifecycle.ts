import { onHide, onShow } from '@dcloudio/uni-app';
import { onUnmounted, watch, type Ref } from 'vue';

interface ScanPageFlow {
  notice: Ref<{ text: string; error: boolean } | null>;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export function useScanPageLifecycle(flow: ScanPageFlow, input: Ref<string>) {
  let visible = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function scheduleNotice() {
    clearTimeout(timer);
    const notice = flow.notice.value;
    if (visible && notice) {
      timer = setTimeout(() => { flow.notice.value = null; }, notice.error ? 6500 : 2500);
    }
  }

  watch(flow.notice, scheduleNotice);
  onShow(() => {
    visible = true;
    flow.resume();
    scheduleNotice();
  });
  onHide(() => {
    visible = false;
    flow.pause();
    input.value = '';
    clearTimeout(timer);
  });
  onUnmounted(() => {
    visible = false;
    clearTimeout(timer);
    flow.dispose();
  });

  return () => visible;
}
