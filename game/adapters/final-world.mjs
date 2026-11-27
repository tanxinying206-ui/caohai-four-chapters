/**
 * 终局大地图（草海 · 最后的嗡鸣）的只读适配器。
 *
 * 这一层只读壳层暴露的 __finalState，不解包、不改 DOM、不判断玩家该不该传送：
 *   ready                —— 大地图 iframe 真正加载完，可以操作
 *   complete             —— 最后的嗡鸣已经通关（壳层收到 FINAL_WON）
 *   safeToOfferTransition —— 通关且可以安全交棒
 *
 * 壳层是 maps/final-world/runtime/shell.html，它内部再套 world.html / mini.html；
 * 三级同源，读的是壳层自己 window 上的对象，所以不需要往下钻 iframe。
 */
export function read(frameWindow) {
  const pending = { ready: false, complete: null, safeToOfferTransition: false };
  if (!frameWindow) return pending;

  try {
    const state = frameWindow.__finalState;
    if (!state) return pending;

    const ready = state.ready === true;
    const complete = state.complete === true;
    return {
      ready,
      complete,
      safeToOfferTransition: complete && state.safeToOfferTransition === true
    };
  } catch (error) {
    if (error?.name === 'SecurityError') return pending;
    throw error;
  }
}
