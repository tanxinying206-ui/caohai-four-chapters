/* ============================================================
   统一操控适配层 · unified-pad
   ------------------------------------------------------------
   把「1 个左摇杆 + 4 个按键」映射到四张地图各自的原有键位上。
   本文件不改任何玩法代码，只在图的 JOY 对象和键盘事件上做转接。

   为什么要这一层：
     三张蜜蜂图已有 JOY 手柄旁路，但只接了升/降/加速，
     交互根本没接；而且相机的自动回正是按键盘鼠标的习惯写的，
     只有一根摇杆时人不方便自己把镜头转回来。

   接入方式（图里加一行 script 即可）：
     <script>window.__PAD_CONFIG={map:'hoverfly'}</script>
     <script src="/app/unified-pad.js"></script>

   安全原则：
     只有在收到过一次外部输入之后才接管（enabled）。
     没人调 __PAD.set() 时，本层一行逻辑都不生效，
     键盘鼠标的原有手感 100% 不变。
   ============================================================ */
(function () {
  'use strict';

  var cfg = window.__PAD_CONFIG || {};
  var MAP = cfg.map || 'unknown';

  /* 每张图的动作表：
     b2  主交互（按下即触发，不延迟）
     b3  次动作（按下即触发）
     b3h 第三动作（b3 按住 1.0 秒才触发，不会和 b3 重复） */
  var ACTIONS = {
    hoverfly:  { b2: 'KeyF', b3: 'Space', b3h: null },   /* 采粉 / 伪装 */
    bumblebee: { b2: 'KeyF', b3: 'KeyG',  b3h: null },   /* 拾取接水浇花 / 丢瓶盖 */
    bee:       { b2: 'KeyF', b3: 'Space', b3h: 'KeyX' }, /* 采粉 / 合成 / 补巢 */
    /* 终局大地图：确认键进"最后的嗡鸣"，次动作回正镜头，按住 1 秒轮换环境机位 */
    final:     { b2: 'KeyF', b3: 'KeyR',  b3h: 'KeyV' },
    beetle:    { b2: null,   b3: null,    b3h: null }
  }[MAP] || { b2: 'KeyF', b3: null, b3h: null };

  var HOLD_SECOND = 1.0;      /* b3 按住多久算"第三动作" */
  var IDLE_BEFORE_RECENTER = 0.35;  /* 摇杆回中多久之后开始回正 */
  var RECENTER_RATE = 1.6;    /* 回正的收敛速度（1/秒） */
  var INPUT_TTL = 3000;       /* 这么久没收到外部输入就放权 */

  var H = null, JOY = null, cam = null, bee = null;
  var enabled = false;
  var lastAct = -1e9;
  var prevB = [0, 0, 0, 0];
  var b3DownAt = 0, b3HeldFired = false;
  var idleSince = 0;
  var lastFrame = 0;

  var st = { x: 0, y: 0, sk: 0, b: [0, 0, 0, 0] };

  /* ---------------- 找图的把手 ---------------- */
  function resolve() {
    /* 三张图把接口挂在不同的老名字上，且互为别名，所以按"谁有 JOY 用谁"来挑 */
    var cands = [window.__xty, window.__zxc, window.__yjj, window.__wld];
    for (var i = 0; i < cands.length; i++) {
      var h = cands[i];
      if (h && h.JOY && h.cam && h.bee) { H = h; break; }
    }
    /* bee 这张图的 __yjj 里没有 JOY，改用单独挂出来的 __PADJOY */
    if (!H && window.__PADJOY && window.__yjj && window.__yjj.cam && window.__yjj.bee) {
      H = window.__yjj;
    }
    if (!H) return false;
    JOY = H.JOY || window.__PADJOY;
    cam = H.cam; bee = H.bee;
    return !!(JOY && cam && bee);
  }

  /* ---------------- 键盘事件派发 ----------------
     在 document 上派发（冒泡到 window），
     这样挂 window 和挂 document 的监听器都能收到。 */
  function fireKey(code) {
    if (!code) return;
    try {
      var opt = { code: code, key: code, bubbles: true, cancelable: true };
      document.dispatchEvent(new KeyboardEvent('keydown', opt));
      document.dispatchEvent(new KeyboardEvent('keyup', opt));
    } catch (_) {}
  }

  /* ---------------- 外部输入入口 ---------------- */
  function set(x, y, sk, b) {
    st.x = Math.max(-1, Math.min(1, +x || 0));
    st.y = Math.max(-1, Math.min(1, +y || 0));
    st.sk = sk ? 1 : 0;
    if (Array.isArray(b)) {
      for (var i = 0; i < 4; i++) st.b[i] = b[i] ? 1 : 0;
    }
    lastAct = performance.now();
    if (!enabled) {
      enabled = true;
      /* 接管瞬间按下沿基准必须清成"都没按"。
         原来同步成当前按键，第一次 set() 时如果按钮已经按着，
         这个下降沿就永远被吞掉（实测：低帧率下按 1.5 秒都没反应）。 */
      prevB = [0, 0, 0, 0];
      b3DownAt = 0; b3HeldFired = false;
      idleSince = 0;
    }
  }

  function release() {
    set(0, 0, 0, [0, 0, 0, 0]);
    /* 松开放权：让下一次输入重新从头算边沿 */
    st.b = [0, 0, 0, 0];
  }

  /* ---------------- 每帧 ---------------- */
  function frame(tNow) {
    requestAnimationFrame(frame);

    var dt = lastFrame ? Math.min(0.05, (tNow - lastFrame) / 1000) : 0.016;
    lastFrame = tNow;

    if (!H && !resolve()) return;
    if (!enabled) return;

    /* 太久没收到外部输入 → 放权，别一直占着 JOY */
    if (tNow - lastAct > INPUT_TTL) { enabled = false; return; }

    /* 1. 写入 JOY。lastMs 每帧刷新，否则 400ms 后图里会当成掉线 */
    JOY.connected = true;
    JOY.lastMs = tNow;
    JOY.x = st.x;
    JOY.y = st.y;
    JOY.sk = st.sk;
    for (var i = 0; i < 4; i++) JOY.b[i] = st.b[i];

    /* 2. 按键边沿 */
    if (st.b[2] && !prevB[2]) fireKey(ACTIONS.b2);

    if (st.b[3] && !prevB[3]) {
      b3DownAt = tNow;
      b3HeldFired = false;
      fireKey(ACTIONS.b3);
    } else if (st.b[3] && !b3HeldFired && ACTIONS.b3h && (tNow - b3DownAt) > HOLD_SECOND * 1000) {
      b3HeldFired = true;
      fireKey(ACTIONS.b3h);
    }
    if (!st.b[3] && prevB[3]) { b3DownAt = 0; b3HeldFired = false; }

    for (var j = 0; j < 4; j++) prevB[j] = st.b[j];

    /* 3. 自动回正：摇杆回中一段时间后，把镜头慢慢拉回蜜蜂正后方 */
    /* 终局大地图自己按「只有真的往前飞才回正」（和蜜蜂小图同一套判据），
       这里不再叠一层"回中就回正" —— 那会把横移完的镜头硬拽到侧面，
       手感和三张小图就对不上了。 */
    if (MAP === 'final') return;
    var centered = Math.abs(st.x) < 0.12 && Math.abs(st.y) < 0.12 && !st.sk && !st.b[2] && !st.b[3];
    if (!centered) { idleSince = 0; return; }
    if (!idleSince) { idleSince = tNow; return; }
    if (tNow - idleSince < IDLE_BEFORE_RECENTER * 1000) return;

    var want = bee.facing + Math.PI;
    var d = Math.atan2(Math.sin(want - cam.tYaw), Math.cos(want - cam.tYaw));
    if (Math.abs(d) < 0.015) return;
    cam.tYaw += d * (1 - Math.exp(-RECENTER_RATE * dt));
  }

  window.__PAD = {
    map: MAP,
    actions: ACTIONS,
    set: set,
    release: release,
    get active() { return enabled; },
    get ready() { return !!H; },
    get state() { return { x: st.x, y: st.y, sk: st.sk, b: st.b.slice() }; }
  };

  requestAnimationFrame(frame);
})();
