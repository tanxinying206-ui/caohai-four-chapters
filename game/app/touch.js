/**
 * 触控层。
 * 只做两件事：
 *   1) 边缘按钮 → 向同源 iframe 派发合成键盘事件（原页键位、原页监听器，不改原文件）
 *   2) 中间区域 pointer-events:none，让真实触摸直达地图（转视角、音频解锁都靠它）
 * 触点在取消、失焦、切图、旋转时全部释放，避免按键卡住。
 */

const KEY_LABEL = {
  KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D',
  KeyE: 'E', KeyQ: 'Q', KeyC: 'C', KeyF: 'F', KeyG: 'G',
  KeyB: '手账', KeyR: '回正', KeyM: 'M', KeyP: 'P',
  Space: '空格', ShiftLeft: '加速', Escape: 'Esc', Tab: 'Tab', Enter: 'Enter'
};

function keyOf(code) {
  if (code === 'Space') return ' ';
  if (code.startsWith('Key')) return code.slice(3).toLowerCase();
  return code;
}

/** 在 iframe 自己的 realm 里构造事件，避免跨 realm 包装导致的属性丢失。 */
function makeKeyEvent(win, type, code) {
  const Ctor = win.KeyboardEvent || window.KeyboardEvent;
  return new Ctor(type, {
    code,
    key: keyOf(code),
    keyCode: code === 'Space' ? 32 : 0,
    which: code === 'Space' ? 32 : 0,
    bubbles: true,
    cancelable: true,
    composed: true
  });
}

export class TouchLayer {
  constructor(root, map, getFrame) {
    this.root = root;
    this.map = map;
    this.getFrame = getFrame;
    this.held = new Set();
    this.enabled = false;
    this.onBlur = () => this.releaseAll();
  }

  static shouldShow() {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const narrow = window.innerWidth <= 900;
    const touch = 'ontouchstart' in window && navigator.maxTouchPoints > 0;
    return touch && (coarse || narrow);
  }

  build() {
    const cfg = this.map.touch || {};
    this.root.innerHTML = '';
    if (!cfg.move) return;

    const left = document.createElement('div');
    left.className = 'touch-cluster touch-cluster--left';
    const grid = {
      up: [2, 4], left: [1, 4], down: [1, 5], right: [1, 6]
    };
    // 三列三行：上行居中，中行左右，下行居中
    left.appendChild(this.button('W', 'KeyW', { style: 'grid-area:1/2' }));
    left.appendChild(this.button('A', 'KeyA', { style: 'grid-area:2/1' }));
    left.appendChild(this.button('S', 'KeyS', { style: 'grid-area:2/2' }));
    left.appendChild(this.button('D', 'KeyD', { style: 'grid-area:2/3' }));

    const right = document.createElement('div');
    right.className = 'touch-cluster touch-cluster--right';

    const stack = [];
    if (cfg.up) stack.push({ label: `升 ${KEY_LABEL[cfg.up] || ''}`.trim(), code: cfg.up });
    if (cfg.down) stack.push({ label: `降 ${KEY_LABEL[cfg.down] || ''}`.trim(), code: cfg.down });
    if (cfg.accel) stack.push({ label: KEY_LABEL[cfg.accel] || '加速', code: cfg.accel });
    if (cfg.action) stack.push({ label: KEY_LABEL[cfg.action] || '互动', code: cfg.action, wide: true });
    for (const extra of cfg.extras || []) stack.push({ label: KEY_LABEL[extra] || extra, code: extra });

    for (const item of stack) right.appendChild(this.button(item.label, item.code, { wide: item.wide }));

    this.root.appendChild(left);
    this.root.appendChild(right);
    this.root.dataset.on = 'true';
    this.enabled = true;

    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseAll(); });
    window.addEventListener('orientationchange', this.onBlur);
  }

  button(label, code, { wide = false, style = '' } = {}) {
    const b = document.createElement('button');
    b.className = 'tbtn' + (wide ? ' tbtn--wide' : '');
    b.type = 'button';
    b.textContent = label;
    b.dataset.code = code;
    if (style) b.style.cssText = style;

    const down = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (this.held.has(code)) return;
      this.held.add(code);
      b.dataset.down = 'true';
      const frame = this.getFrame();
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.dispatchEvent(makeKeyEvent(frame.contentWindow, 'keydown', code)); } catch (_) {}
      }
    };
    const up = (ev) => {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (!this.held.has(code)) return;
      this.held.delete(code);
      b.dataset.down = 'false';
      const frame = this.getFrame();
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.dispatchEvent(makeKeyEvent(frame.contentWindow, 'keyup', code)); } catch (_) {}
      }
    };

    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }

  releaseAll() {
    for (const code of Array.from(this.held)) {
      this.held.delete(code);
      const frame = this.getFrame();
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.dispatchEvent(makeKeyEvent(frame.contentWindow, 'keyup', code)); } catch (_) {}
      }
    }
    this.root.querySelectorAll('.tbtn').forEach((b) => (b.dataset.down = 'false'));
  }

  destroy() {
    this.releaseAll();
    window.removeEventListener('blur', this.onBlur);
    this.root.innerHTML = '';
    this.root.dataset.on = 'false';
    this.enabled = false;
  }
}
