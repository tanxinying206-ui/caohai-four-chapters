/**
 * 草海 · 暖暮 — 只读通关适配器（completion.adapter.mjs）
 * ---------------------------------------------------------------------------
 * 用法（总入口父页面）：
 *   const { read } = await import('./completion.adapter.mjs');
 *   const s = read(iframe.contentWindow);   // { ready, complete, safeToOfferTransition }
 *
 * 约束（与本项目交接规范一致）：
 *   · 只读。不写 iframe DOM、不注入脚本、不派发键盘/鼠标、不调用任何传送或调试入口。
 *   · 只用原图**自己已经挂到 window 上的公开对象**，本包没有向原 HTML 添加任何一行。
 *   · 加载中返回 { ready:false, complete:null }，绝不用 iframe 的 load 事件冒充「可玩」。
 *
 * 读取的原生状态（均为原图既有实现，出处见交接说明.md 第 4 节）：
 *   window.__zxc                    原图 `window.__zxc = API`（同对象别名 __xty / __yjj）
 *   window.__zxc.bee.group          THREE.Group | null —— 资产装配完成后非空
 *   window.__zxc.FARM.bloomCount    number —— 已开花的株数（getter，只增不减）
 *   window.__zxc.FARM.total         number —— 花苗总株数（实测 28）
 *   window.__zxc.GAME.stage         number —— 任务阶段 0..5
 *   window.__zxc.GAME.trips         number —— 浇水的趟数
 *   #boot.gone                      载入层淡出完成
 *   #toast.on                       瞬时提示条正在显示（含通关提示）
 *   #tut-fly                        试飞教学浮层（存在 = 教学未结束）
 */

const EMPTY = Object.freeze({ ready: false, complete: null, safeToOfferTransition: false });

export function read(frameWindow) {
  /** @type {{ready:boolean, complete:boolean|null, safeToOfferTransition:boolean}} */
  const state = { ready: false, complete: null, safeToOfferTransition: false };

  let doc;
  try {
    if (!frameWindow || !frameWindow.document) return state;
    doc = frameWindow.document;            // 跨域会抛错 → 视为不可读
  } catch (e) {
    return state;
  }

  const api = frameWindow.__zxc;           // 原图公开对象；未装配完时为 undefined
  if (!api || !api.bee) return state;

  const boot = doc.getElementById('boot');
  const bootGone = !!(boot && boot.classList.contains('gone'));
  const assembled = !!(api.bee.group);     // 「角色已落地」的原生标志
  if (!bootGone || !assembled) return state;   // 加载中：ready:false, complete:null

  state.ready = true;

  /* 通关 = 花田全部开花。原图自己用同一个条件播放结尾音（createMeadowAudio 内
     FARM.total>0 && FARM.bloomCount===FARM.total），HUD 也按它把「开花 N/28」写满。 */
  const farm = api.FARM;
  const total = farm ? Number(farm.total) : 0;
  const bloom = farm ? Number(farm.bloomCount) : 0;
  state.complete = total > 0 && bloom >= total;

  /* 通关时刻原图会弹 1.6 秒提示条（#toast.on）；试飞教学浮层 #tut-fly 也算进行中。
     两者都清掉之后才允许总入口弹 UI，避免盖住原有的过场/结算。 */
  const tut = doc.getElementById('tut-fly');
  const toast = doc.getElementById('toast');
  const toastOn = !!(toast && toast.classList.contains('on'));
  state.safeToOfferTransition = state.complete === true && !tut && !toastOn;

  return state;
}

/** 调试用：返回本适配器依赖的原生字段当前值（只读），便于总入口核对。 */
export function describe(frameWindow) {
  try {
    const api = frameWindow && frameWindow.__zxc;
    if (!api) return null;
    const farm = api.FARM, game = api.GAME;
    return {
      stage: game ? game.stage : null,
      trips: game ? game.trips : null,
      hasCap: game ? !!game.cap : null,
      hasWater: game ? !!game.water : null,
      bloomCount: farm ? farm.bloomCount : null,
      total: farm ? farm.total : null
    };
  } catch (e) {
    return null;
  }
}

export default { read, describe, EMPTY };
