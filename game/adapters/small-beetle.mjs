/**
 * 花园弹射 · 通关状态只读适配器
 * ------------------------------------------------------------------
 * 供总入口在父页面 `import` 后调用。只读取地图页已经公开的原生状态，
 * 不写 DOM、不调地图内部函数、不注入脚本、不模拟键鼠、不使用调试接口改写状态。
 *
 *   原生状态来源（均在地图页自身脚本里产生，非本包新增）：
 *     frameWindow.__game            —— 地图脚本末尾导出的只读引用集合
 *     frameWindow.__game.GAME       —— 玩法状态机对象
 *     frameWindow.__game.GAME.won   —— boolean，winGame() 里置 true，resetRun() 里置回 false
 *     frameWindow.__game.GAME.mode  —— string：'walk' | 'aim' | 'fly' | 'god' | 'win'
 *     #boot 元素 class 含 'gone'     —— finishBoot() 里加上，表示资产装完、主循环已启动
 *     #win  元素 class 含 'on'       —— winGame() 里加上，resetRun() / 两个按钮里移除
 *
 *   用法：
 *     import { read } from './completion.adapter.mjs';
 *     const st = read(iframe.contentWindow);
 *     // => { ready, complete, safeToOfferTransition }
 */

const MODES = new Set(['walk', 'aim', 'fly', 'god', 'win']);

/** 场地未就绪 / 不可读时的统一返回值 */
function unknown() {
  return { ready: false, complete: null, safeToOfferTransition: false };
}

/**
 * 判断 #win 卡片自己的入场动画是否已经跑完。
 * 结算卡的 opacity / transform 是 CSS transition（0.55s / 0.58s），
 * 动画期间弹总入口会撞在过场里，所以这里等它自然结束。
 * 拿不到 getAnimations 时按「已完成」处理（旧内核），不会卡死流程。
 */
function settleFinished(winEl) {
  try {
    if (!winEl || typeof winEl.getAnimations !== 'function') return true;
    const running = winEl.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
    return running.length === 0;
  } catch (_) {
    return true;
  }
}

export function read(frameWindow) {
  if (!frameWindow) return unknown();

  let doc, game;
  try {
    /* 跨源、about:blank、已被销毁的 frame 都会在这里抛错或拿到空对象 */
    doc = frameWindow.document;
    game = frameWindow.__game;
  } catch (_) {
    return unknown();
  }
  if (!doc || doc.readyState === 'loading' || !game) return unknown();

  const GAME = game.GAME;
  if (!GAME || typeof GAME !== 'object') return unknown();

  /* ---- 是否已经「可以玩」：不看 iframe 的 load 事件，看地图自己的开场流程 ---- */
  let bootEl = null;
  try { bootEl = doc.getElementById('boot'); } catch (_) { }
  const bootGone = !!bootEl && (
    (bootEl.classList && bootEl.classList.contains('gone')) ||
    bootEl.style.display === 'none'
  );
  const modeOk = typeof GAME.mode === 'string' && MODES.has(GAME.mode);
  const ready = bootGone && modeOk;
  if (!ready) return unknown();

  /* ---- 任务是否完成 ---- */
  const complete = GAME.won === true;

  /* ---- 此刻是否适合弹出总入口 UI ---- */
  let winEl = null;
  try { winEl = doc.getElementById('win'); } catch (_) { }
  const winOn = !!winEl && !!winEl.classList &&
    winEl.classList.contains('on');

  /* 结算卡还在入场 / 玩家还处在指针锁定（鼠标被地图占着）时，先别弹 */
  const locked = GAME.locked === true;
  const safeToOfferTransition =
    complete === true && winOn === true && !locked && settleFinished(winEl);

  return { ready: true, complete, safeToOfferTransition };
}

export default { read };
