/**
 * 基础层：DOM 助手、本地会话、服务端时钟、提示、弹层、背景场景、英雄线稿、公共环境声。
 * 只放与具体页面无关的东西。
 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function el(tag, attrs = {}, html) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  if (html !== undefined) node.innerHTML = html;
  return node;
}

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------------ 时间 */

export function fmtClock(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function fmtRelative(at, serverNow) {
  const diff = Math.max(0, Math.round((serverNow - at) / 1000));
  if (diff < 60) return `${diff}s 前`;
  return `${Math.floor(diff / 60)}m 前`;
}

/* ------------------------------------------------------------------ 会话 */

const SESSION_KEY = 'caohai.session.v1';
const PREF_KEY = 'caohai.prefs.v1';

export function saveSession(obj) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(obj)); } catch (_) {}
}
export function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) { return null; }
}
export function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
}
export function savePrefs(obj) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(obj)); } catch (_) {}
}
export function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (_) { return {}; }
}

/* ---------------------------------------------------------------- 单人存档
   四张原图自己都不带存档，关掉标签页就从头开始。这里只在"站点这一层"
   记一件事：某位英雄的图有没有通关。原图的内部进度不碰（也碰不到），
   所以重进同一张图仍然是重打这张图，只是不再需要把四张都一次打完。 */

const PROGRESS_KEY = 'caohai.progress.v1';

export function loadProgress() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null');
    if (!raw || typeof raw !== 'object' || !raw.maps || typeof raw.maps !== 'object') {
      return { v: 1, maps: {}, updatedAt: 0 };
    }
    return { v: 1, maps: raw.maps, updatedAt: Number(raw.updatedAt) || 0 };
  } catch (_) { return { v: 1, maps: {}, updatedAt: 0 }; }
}
export function saveProgress(obj) {
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(obj)); } catch (_) {}
}
export function clearProgress() {
  try { localStorage.removeItem(PROGRESS_KEY); } catch (_) {}
  /* 终局大地图自己的进度（农药区解锁 / 可重玩终局）也一起清，否则"清空存档"只清一半 */
  try { localStorage.removeItem('caohai.final.v1'); } catch (_) {}
}

/* ------------------------------------------------------------------ 提示 */

let toastHost = null;
export function toast(msg, tone = 'info', ms = 3200) {
  toastHost = toastHost || $('#toasts');
  const node = el('div', { class: 'toast', dataset: { tone } }, esc(msg));
  toastHost.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity 200ms, transform 200ms';
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    setTimeout(() => node.remove(), 220);
  }, ms);
  return node;
}

/* ------------------------------------------------------------------ 弹层 */

let modalCleanup = null;

export function openModal({ eyebrow = '', title = '', body = '', actions = [], onMount = null, dismissible = false }) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      ${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}
      ${title ? `<h3>${esc(title)}</h3>` : ''}
      ${body}
      <div class="modal-actions">${actions.map((a) => `<button class="${a.kind === 'primary' ? 'cta cta--primary cta--compact' : 'ghost-btn'}" data-modal-action="${esc(a.id)}">${esc(a.label)}</button>`).join('')}</div>
    </div>`;
  root.hidden = false;
  const prevFocus = document.activeElement;

  const close = (id = null) => {
    root.hidden = true;
    root.innerHTML = '';
    if (modalCleanup) { try { modalCleanup(); } catch (_) {} modalCleanup = null; }
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    return id;
  };

  for (const a of actions) {
    const btn = root.querySelector(`[data-modal-action="${a.id}"]`);
    if (!btn) continue;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (!a.keepOpen) close(a.id);
      if (a.onClick) a.onClick(ev, close);
    });
  }

  const onKey = (ev) => {
    if (ev.key === 'Escape' && dismissible) { ev.stopPropagation(); close('escape'); }
  };
  document.addEventListener('keydown', onKey, true);
  modalCleanup = () => document.removeEventListener('keydown', onKey, true);

  const first = root.querySelector('[data-modal-action]');
  if (first) first.focus();

  if (onMount) onMount(root, close);
  return { root, close };
}

export function closeModal() {
  const root = $('#modal-root');
  if (!root.hidden) { root.hidden = true; root.innerHTML = ''; }
}

/* ------------------------------------------------------------------ 背景场景 */

/** 用确定性伪随机生成草叶轮廓，避免依赖任何图片素材。 */
function bladePath(count, height, seed, jitterX = 0) {
  let out = '';
  let rnd = seed;
  const next = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < count; i++) {
    const x = (i / count) * 1600 + next() * jitterX;
    const w = 3 + next() * 9;
    const h = height * (0.35 + next() * 0.65);
    const sway = (next() - 0.5) * h * 0.5;
    out += `M${x.toFixed(1)} 380 C${(x + sway * 0.4).toFixed(1)} ${(380 - h * 0.55).toFixed(1)} ${(x + sway).toFixed(1)} ${(380 - h * 0.86).toFixed(1)} ${(x + sway * 1.2).toFixed(1)} ${(380 - h).toFixed(1)} C${(x + sway * 0.7 + w).toFixed(1)} ${(380 - h * 0.6).toFixed(1)} ${(x + w * 1.4).toFixed(1)} 372 ${(x + w).toFixed(1)} 380 Z `;
  }
  return out;
}

export function renderScene() {
  const far = $('#grass-far');
  const near = $('#grass-near');
  if (far) far.innerHTML = `<path d="${bladePath(150, 300, 9781, 6)}" fill="#16241d"/>`;
  if (near) near.innerHTML = `<path d="${bladePath(88, 280, 4471, 10)}" fill="#0a1410"/><path d="${bladePath(40, 190, 991, 14)}" fill="#0e1a15" opacity="0.8"/>`;

  const motes = $('#motes');
  if (!motes) return;
  motes.innerHTML = '';
  for (let i = 0; i < 22; i++) {
    const m = el('span', { class: 'mote' });
    m.style.left = `${(i * 4.7 + (i % 5) * 3) % 100}%`;
    m.style.top = `${58 + (i % 7) * 5}%`;
    m.style.animationDuration = `${9 + (i % 6) * 2.4}s`;
    m.style.animationDelay = `${(i % 11) * 1.3}s`;
    m.style.opacity = `${0.25 + ((i % 4) * 0.14)}`;
    motes.appendChild(m);
  }
}

/* ------------------------------------------------------------------ 英雄线稿 */

const HERO_ART = {
  /* 蚜蝇：细长腹、大复眼、长翅 —— 螳螂岛之夜 */
  hoverfly: `
    <ellipse class="soft" cx="32" cy="26" rx="15" ry="5" transform="rotate(-30 32 26)"/>
    <ellipse class="soft" cx="88" cy="26" rx="15" ry="5" transform="rotate(30 88 26)"/>
    <ellipse class="fill" cx="60" cy="50" rx="10.5" ry="9"/>
    <ellipse class="soft" cx="60" cy="79" rx="9" ry="22"/>
    <circle class="stroke" cx="60" cy="33" r="9" fill="none"/>
    <circle class="fill" cx="56.4" cy="32" r="3.5"/>
    <circle class="fill" cx="63.6" cy="32" r="3.5"/>
    <path class="stroke" d="M54 26 L49 17 M66 26 L71 17" fill="none" stroke-width="1.3"/>
    <path class="soft" d="M52.5 69 H67.5 M52 78 H68 M52.5 87 H67.5" fill="none" stroke-width="1.2" stroke-linecap="round"/>`,
  /* 熊蜂：圆胖、绒毛横纹 —— 草海暖暮 */
  bumblebee: `
    <ellipse class="soft" cx="30" cy="30" rx="14" ry="6" transform="rotate(-28 30 30)"/>
    <ellipse class="soft" cx="90" cy="30" rx="14" ry="6" transform="rotate(28 90 30)"/>
    <ellipse class="fill" cx="60" cy="50" rx="14" ry="10"/>
    <ellipse class="soft" cx="60" cy="76" rx="18.5" ry="19"/>
    <circle class="stroke" cx="60" cy="34" r="10" fill="none"/>
    <circle class="fill" cx="56" cy="33" r="3.4"/>
    <circle class="fill" cx="64" cy="33" r="3.4"/>
    <path class="stroke" d="M53 25.5 L47 16 M67 25.5 L73 16" fill="none" stroke-width="1.3"/>
    <path class="soft" d="M43 66 Q60 71 77 66 M42 77 Q60 82 78 77 M45 89 Q60 93 75 89" fill="none" stroke-width="1.3"/>`,
  /* 金龟子：硬鞘翅中缝与六足 —— 花园弹射 */
  beetle: `
    <path class="fill" d="M60 40 C76 40 84 54 84 74 C84 92 74 100 60 100 C46 100 36 92 36 74 C36 54 44 40 60 40 Z"/>
    <path class="stroke" d="M60 40 C76 40 84 54 84 74 C84 92 74 100 60 100 C46 100 36 92 36 74 C36 54 44 40 60 40 Z" stroke-width="1.7"/>
    <path class="stroke" d="M60 42 V99" stroke-width="1.4" fill="none"/>
    <path class="soft" d="M43 60 Q51 64 57 60 M77 60 Q69 64 63 60 M45 78 Q52 81 57 78 M75 78 Q68 81 63 78" fill="none" stroke-width="1.2"/>
    <circle class="fill" cx="60" cy="30" r="8.5"/>
    <circle class="stroke" cx="60" cy="30" r="8.5" fill="none"/>
    <path class="stroke" d="M53 24 L46 16 M67 24 L74 16" fill="none" stroke-width="1.3"/>
    <path class="soft" d="M35 58 L22 50 M85 58 L98 50 M33 72 L19 70 M87 72 L101 70 M36 88 L23 94 M84 88 L97 94" fill="none" stroke-width="1.2"/>`,
  /* 蜜蜂：窄翅、三节横纹 —— 荒原拾遗 */
  bee: `
    <ellipse class="soft" cx="31" cy="27" rx="15" ry="4.5" transform="rotate(-32 31 27)"/>
    <ellipse class="soft" cx="89" cy="27" rx="15" ry="4.5" transform="rotate(32 89 27)"/>
    <ellipse class="fill" cx="60" cy="50" rx="11" ry="9"/>
    <ellipse class="fill" cx="60" cy="78" rx="12" ry="22"/>
    <circle class="stroke" cx="60" cy="33" r="9.5" fill="none"/>
    <circle class="fill" cx="56.2" cy="32" r="3.4"/>
    <circle class="fill" cx="63.8" cy="32" r="3.4"/>
    <path class="stroke" d="M53.5 26 L48 17 M66.5 26 L72 17" fill="none" stroke-width="1.3"/>
    <path class="soft" d="M48.5 67 H71.5 M48 76 H72 M48.5 85 H71.5 M50 94 H70" fill="none" stroke-width="1.6" stroke-linecap="round"/>`
};

export function heroArt(heroId, accent) {
  const body = HERO_ART[heroId] || HERO_ART.bee;
  const a = accent || '#d9a45b';
  // 描边与填色都由 .hero-art 的 CSS 变量控制，卡片与简介页共用同一套画法
  return `<svg class="hero-art" viewBox="0 0 120 120" role="img" aria-hidden="true" style="--accent:${a}">${body}</svg>`;
}

/* ------------------------------------------------------------------ 公共环境声 */

export const ambient = {
  ctx: null,
  gain: null,
  enabled: true,
  armed: false,
  start() {
    if (!this.enabled || this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const ctx = this.ctx;
    const master = ctx.createGain();
    master.gain.value = 0.0001;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    master.connect(filter).connect(ctx.destination);

    [110, 164.81, 220].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = i === 2 ? 'triangle' : 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = i === 2 ? 0.16 : 0.5;
      osc.connect(g).connect(master);
      osc.start();
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.05 + i * 0.017;
      const lg = ctx.createGain();
      lg.gain.value = i === 2 ? 0.08 : 0.28;
      lfo.connect(lg).connect(g.gain);
      lfo.start();
    });

    this.gain = master;
    master.gain.exponentialRampToValueAtTime(0.028, ctx.currentTime + 4);
    this.armed = true;
  },
  fadeTo(v, sec = 0.6) {
    if (!this.ctx || !this.gain) return;
    const t = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(t);
    this.gain.gain.setTargetAtTime(Math.max(0.0001, v), t, sec / 3);
  },
  setEnabled(on) {
    this.enabled = on;
    if (on) { this.start(); if (this.ctx) { this.ctx.resume(); this.fadeTo(0.028, 0.8); } }
    else { this.fadeTo(0.0001, 0.4); }
  }
};
