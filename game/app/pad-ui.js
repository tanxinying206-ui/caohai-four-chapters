/* ============================================================
   手机端触摸手柄 · pad-ui
   ------------------------------------------------------------
   1 根左摇杆 + 4 个动作键，一套控件同时服务六种地图。

   为什么不改地图文件：
     地图原件逐字节保留是这份工程的红线。所有输入都从外部驱动：

     pad 模式  ── 目标 iframe 已加载 /app/unified-pad.js（三张蜜蜂图 + 终局大地图），
                  每帧把摇杆与按键写进 __PAD.set()，由适配层转成各图原键位。
     keys 模式 ── 目标 iframe 没有 __PAD（金龟子、跳瓶盖），
                  直接往它的 window 合成 KeyboardEvent，等价于有人在按键盘。

   触摸分流：
     摇杆与按键吃 pointer，其余区域 pointer-events:none，
     单指拖拽照常穿透到 iframe，用于转视角（三张图都靠 pointer 拖拽）。
   ============================================================ */

/* 每张图的按键语义。slot 固定 4 个，顺序即屏幕上的排布。 */
const PROFILES = {
  /* —— pad 模式：slot 直接对应 JOY.b[0..3] —— */
  final: {
    mode: 'pad',
    labels: ['升', '降', '确认', '回正']
  },
  hoverfly: {
    mode: 'pad',
    labels: ['升', '降', '采粉', '伪装']
  },
  bumblebee: {
    mode: 'pad',
    labels: ['升', '降', '拾取', '丢盖']
  },
  bee: {
    mode: 'pad',
    labels: ['升', '降', '采粉', '合成']
  },

  /* —— keys 模式：slot 对应具体键码 —— */
  beetle: {
    mode: 'keys',
    labels: ['起飞', '降', '交互', '加速'],
    codes: ['Space', 'KeyQ', 'KeyF', 'ShiftLeft']
  },
  beetlefly: {
    mode: 'keys',
    labels: ['升高', '降低', '交互', '加速'],
    codes: ['KeyE', 'KeyQ', 'KeyF', 'ShiftLeft']
  },
  mini: {
    mode: 'keys',
    labels: ['跳', '技能', '交互', '换人'],
    codes: ['Space', 'KeyR', 'KeyF', 'KeyQ']
  }
};

/* 摇杆几何：底座半径、可用行程、死区 */
const BASE_SIZE = 132;
const KNOB_SIZE = 58;
const TRAVEL = 40;
const DEADZONE = 0.18;
/* keys 模式下把摇杆折算成方向键的阈值 */
const KEY_THRESHOLD = 0.38;

const KEY_OF = {
  Space: ' ',
  KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd',
  KeyE: 'e', KeyQ: 'q', KeyF: 'f', KeyG: 'g', KeyC: 'c', KeyR: 'r',
  ShiftLeft: 'Shift'
};

function keyValue(code) {
  if (KEY_OF[code]) return KEY_OF[code];
  return code.startsWith('Key') ? code.slice(3).toLowerCase() : code;
}

/* 在目标 realm 里构造事件，跨 window 包装会丢属性 */
function makeKeyEvent(win, type, code) {
  const Ctor = win.KeyboardEvent || window.KeyboardEvent;
  return new Ctor(type, {
    code,
    key: keyValue(code),
    keyCode: code === 'Space' ? 32 : 0,
    which: code === 'Space' ? 32 : 0,
    bubbles: true,
    cancelable: true,
    composed: true
  });
}

export class PadUI {
  /**
   * @param {HTMLElement} root  挂载点（覆盖整个舞台，pointer-events:none）
   * @param {object} opts
   * @param {string} opts.mapId             PROFILES 的键
   * @param {() => (Window|null)} opts.getWin  每帧取目标 window（可能还没加载好）
   * @param {() => (string|null)} [opts.getMapId] 每帧取当前该用哪套配置（终局会在大地图/跳瓶盖之间切）
   */
  constructor(root, { mapId, getWin, getMapId }) {
    this.root = root;
    this.profile = PROFILES[mapId] || PROFILES.beetle;
    this.mapId = mapId;
    this.getWin = getWin || (() => null);
    this.getMapId = getMapId || null;

    this.enabled = false;
    this.stick = null;

    /* 摇杆状态 */
    this.pointerId = null;
    this.nx = 0;
    this.ny = 0;
    this.travel = 0;

    /* 按键状态：0/1 */
    this.btn = [0, 0, 0, 0];
    this.btnDownAt = [0, 0, 0, 0];

    /* keys 模式：已经派发下去的键，用于精确抬起 */
    this.keyHeld = new Set();
    this.pendingUp = new Map();

    /* keys 模式：上一帧摇杆折算出的方向集合 */
    this.dirHeld = new Set();

    this.raf = 0;
    this.dirty = 0;         // 松手后还要补几帧零值
    this.lastPadReady = false;
    this.onRelease = () => this.releaseAll();

    /* 按键：pointerId → slot，抬起时按下标精确释放 */
    this.btnPointer = new Map();
    this._btnWinBound = false;
    this._btnUpHandler = (ev) => {
      const slot = this.btnPointer.get(ev.pointerId);
      if (slot === undefined) return;
      this.btnPointer.delete(ev.pointerId);
      this.btn[slot] = 0;
      const el = this.root.querySelector(`.pad-btn[data-slot="${slot}"]`);
      if (el) el.dataset.down = 'false';
      this._afterRelease(slot);
      /* 全松开了必须再补几帧零值：_writePad 在"没触摸也没按键"时会直接跳过，
         不补的话地图会一直以为这个键还按着。 */
      if (!this.btn.some(Boolean)) this.dirty = 3;
      if (!this.btnPointer.size) this._detachBtnWindow();
    };
  }

  static shouldShow() {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const narrow = window.innerWidth <= 900;
    const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    return touch && (coarse || narrow);
  }

  /* ------------------------------------------------------------ 构建 */
  build() {
    if (this.enabled) return;
    this._render();

    window.addEventListener('blur', this.onRelease);
    document.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('orientationchange', this.onRelease);

    this.root.dataset.on = 'true';
    this.enabled = true;
    this._loop();
  }

  /* 终局会从大地图切到跳瓶盖：模式（pad/keys）和键位都不一样，整块重建。 */
  _switchProfile(id) {
    const next = PROFILES[id];
    if (!next || next === this.profile) return;
    this.releaseAll();
    this.profile = next;
    this.mapId = id;
    if (this.enabled) this._render();
  }

  _render() {
    this.root.innerHTML = '';

    const labels = this.profile.labels || [];

    /* —— 摇杆 —— */
    const stick = document.createElement('div');
    stick.className = 'pad-stick';
    stick.dataset.active = 'false';
    stick.innerHTML = '<div class="pad-ring" aria-hidden="true"></div>' +
      '<div class="pad-knob" aria-hidden="true"></div>' +
      '<span class="pad-stick-hint">移动</span>';
    this.root.appendChild(stick);
    this.stick = stick;
    this.knob = stick.querySelector('.pad-knob');

    /* —— 4 个动作键：菱形排布，主交互放在最外侧 —— */
    const btns = document.createElement('div');
    btns.className = 'pad-btns';
    const SLOT_POS = ['b0', 'b1', 'b2', 'b3'];   // 上 / 下 / 右下主键 / 左
    for (let i = 0; i < 4; i++) {
      const label = labels[i];
      if (!label) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pad-btn pad-btn--' + SLOT_POS[i] + (i === 2 ? ' pad-btn--main' : '');
      b.dataset.slot = String(i);
      b.innerHTML = `<span>${label}</span>`;
      btns.appendChild(b);
      this._bindButton(b, i);
    }
    this.root.appendChild(btns);

    this._bindStick(stick);
  }

  _onVisibility() {
    if (document.hidden) this.releaseAll();
  }

  /* ------------------------------------------------------------ 摇杆 */
  /* 不在元素上做 pointer capture：移动端（尤其 iOS）在 capture + touchend 的组合下
     偶尔不派发 pointerup，摇杆就会卡在推满状态。改成 window 级监听，
     手指划出摇杆范围也照样能收到。 */
  _bindStick(el) {
    const down = (ev) => {
      if (this.pointerId !== null) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.pointerId = ev.pointerId;
      el.dataset.active = 'true';
      this._attachWindow();
      this._moveStick(ev);
    };
    const move = (ev) => {
      if (ev.pointerId !== this.pointerId) return;
      ev.preventDefault();
      this._moveStick(ev);
    };
    const up = (ev) => {
      if (ev.pointerId !== this.pointerId) return;
      this.pointerId = null;
      el.dataset.active = 'false';
      this.nx = 0; this.ny = 0; this.travel = 0;
      if (this.knob) this.knob.style.transform = 'translate(-50%, -50%)';
      this.dirty = 3;                     // 补几帧零值，确保地图收到松手
      this._detachWindow();
    };

    this._stickUp = up;
    this._stickMove = move;
    el.addEventListener('pointerdown', down);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _attachWindow() {
    if (this._winBound) return;
    this._winBound = true;
    window.addEventListener('pointermove', this._stickMove, true);
    window.addEventListener('pointerup', this._stickUp, true);
    window.addEventListener('pointercancel', this._stickUp, true);
  }

  _detachWindow() {
    if (!this._winBound) return;
    this._winBound = false;
    window.removeEventListener('pointermove', this._stickMove, true);
    window.removeEventListener('pointerup', this._stickUp, true);
    window.removeEventListener('pointercancel', this._stickUp, true);
  }

  _moveStick(ev) {
    const r = this.stick.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let dx = ev.clientX - cx;
    let dy = ev.clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > TRAVEL) { dx = dx / len * TRAVEL; dy = dy / len * TRAVEL; }
    this.travel = Math.min(1, len / TRAVEL);
    this.nx = dx / TRAVEL;
    this.ny = -dy / TRAVEL;               // 屏幕向上 = 前进
    if (Math.abs(this.nx) < DEADZONE) this.nx = 0;
    if (Math.abs(this.ny) < DEADZONE) this.ny = 0;
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  }

  /* ------------------------------------------------------------ 按键 */
  /* 和摇杆同样的理由：抬起统一在 window 上收，不依赖元素自身的 pointerup。
     手指按住后滑出按钮也保持按下，直到真正抬起才释放。 */
  _bindButton(el, slot) {
    const down = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (this.btn[slot]) return;
      this.btn[slot] = 1;
      this.btnDownAt[slot] = performance.now();
      this.btnPointer.set(ev.pointerId, slot);
      el.dataset.down = 'true';
      this._attachBtnWindow();
      this._afterPress(slot);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _attachBtnWindow() {
    if (this._btnWinBound) return;
    this._btnWinBound = true;
    window.addEventListener('pointerup', this._btnUpHandler, true);
    window.addEventListener('pointercancel', this._btnUpHandler, true);
  }

  _detachBtnWindow() {
    if (!this._btnWinBound) return;
    this._btnWinBound = false;
    window.removeEventListener('pointerup', this._btnUpHandler, true);
    window.removeEventListener('pointercancel', this._btnUpHandler, true);
  }

  /* 手指点一下往往只有 40~60ms，低于一帧就抬会丢输入。
     keys 模式下把抬起推迟到至少 90ms，保证游戏至少读到一次按下。 */
  _afterPress(slot) {
    if (this.profile.mode !== 'keys') return;
    const code = (this.profile.codes || [])[slot];
    if (!code) return;
    const t = this.pendingUp.get(slot);
    if (t) { clearTimeout(t); this.pendingUp.delete(slot); }
    const win = this.getWin();
    if (!win) return;
    this.keyHeld.add(code);
    try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keydown', code)); } catch (_) {}
  }

  _afterRelease(slot) {
    if (this.profile.mode !== 'keys') return;
    const code = (this.profile.codes || [])[slot];
    if (!code) return;
    const held = performance.now() - (this.btnDownAt[slot] || 0);
    const wait = Math.max(0, 90 - held);
    const fire = () => {
      this.pendingUp.delete(slot);
      if (this.btn[slot]) return;         // 又按下了，别抬
      this.keyHeld.delete(code);
      const win = this.getWin();
      if (!win) return;
      try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keyup', code)); } catch (_) {}
    };
    if (wait <= 0) fire();
    else this.pendingUp.set(slot, setTimeout(fire, wait));
  }

  /* ------------------------------------------------------------ 每帧写出 */
  _loop() {
    this.raf = requestAnimationFrame(() => this._loop());
    if (!this.enabled) return;

    /* 终局里大地图 ↔ 跳瓶盖是两块完全不同的图，跟着切配置 */
    if (this.getMapId) {
      const id = this.getMapId();
      if (id && id !== this.mapId) this._switchProfile(id);
    }

    if (this.profile.mode === 'pad') this._writePad();
    else this._writeKeys();
  }

  _writePad() {
    const win = this.getWin();
    const pad = win && win.__PAD;
    /* 目标还没准备好就当没碰过，别把松手零值丢掉 */
    if (!pad) { this.lastPadReady = false; return; }
    this.lastPadReady = true;

    const touching = this.pointerId !== null;
    const anyKey = this.btn.some(Boolean);
    if (!touching && !anyKey && this.dirty <= 0) return;   // 空闲时不占用
    if (this.dirty > 0) this.dirty -= 1;

    /* 推到底算加速：蜜蜂三图与大地图都把 JOY.sk 当"加速/冲刺" */
    const sk = (this.travel > 0.86 || this.btn[3]) ? 1 : 0;
    const b = this.btn.map((v) => v ? 1 : 0);
    try { pad.set(this.nx, this.ny, sk, b); } catch (_) {}
  }

  _writeKeys() {
    const win = this.getWin();
    if (!win) return;

    const want = new Set();
    if (this.ny > KEY_THRESHOLD) want.add('KeyW');
    if (this.ny < -KEY_THRESHOLD) want.add('KeyS');
    if (this.nx < -KEY_THRESHOLD) want.add('KeyA');
    if (this.nx > KEY_THRESHOLD) want.add('KeyD');

    for (const code of Array.from(this.dirHeld)) {
      if (want.has(code)) continue;
      this.dirHeld.delete(code);
      try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keyup', code)); } catch (_) {}
    }
    for (const code of want) {
      if (this.dirHeld.has(code)) continue;
      this.dirHeld.add(code);
      try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keydown', code)); } catch (_) {}
    }
  }

  /* ------------------------------------------------------------ 释放 */
  releaseAll() {
    /* 摇杆归零 */
    this.pointerId = null;
    this.nx = 0; this.ny = 0; this.travel = 0;
    if (this.stick) {
      this.stick.dataset.active = 'false';
      if (this.knob) this.knob.style.transform = 'translate(-50%, -50%)';
    }
    this.btnPointer.clear();
    this._detachWindow();
    this._detachBtnWindow();
    for (let i = 0; i < 4; i++) {
      this.btn[i] = 0;
      this.btnDownAt[i] = 0;
      const el = this.root.querySelector(`.pad-btn[data-slot="${i}"]`);
      if (el) el.dataset.down = 'false';
      const t = this.pendingUp.get(i);
      if (t) { clearTimeout(t); this.pendingUp.delete(i); }
    }

    const win = this.getWin();
    if (win) {
      /* keys 模式：抬起所有按着的键 */
      for (const code of Array.from(this.keyHeld)) {
        try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keyup', code)); } catch (_) {}
      }
      for (const code of Array.from(this.dirHeld)) {
        try { (win.document.body || win.document).dispatchEvent(makeKeyEvent(win, 'keyup', code)); } catch (_) {}
      }
      /* pad 模式：写一次全零，别把摇杆留在推满状态 */
      if (this.profile.mode === 'pad' && win.__PAD) {
        try { win.__PAD.set(0, 0, 0, [0, 0, 0, 0]); } catch (_) {}
      }
    }
    this.keyHeld.clear();
    this.dirHeld.clear();
    this.dirty = 0;
  }

  destroy() {
    this.releaseAll();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener('blur', this.onRelease);
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('orientationchange', this.onRelease);
    this.root.innerHTML = '';
    this.root.dataset.on = 'false';
    this.enabled = false;
    this.stick = null;
    this.knob = null;
  }

  /** 供探针读取：现在摇杆推到哪、按了哪些键 */
  get state() {
    return {
      mode: this.profile.mode,
      nx: +this.nx.toFixed(3),
      ny: +this.ny.toFixed(3),
      btn: this.btn.slice(),
      dirs: Array.from(this.dirHeld),
      held: Array.from(this.keyHeld)
    };
  }
}
