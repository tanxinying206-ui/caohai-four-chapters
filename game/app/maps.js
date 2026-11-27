/**
 * 地图接入层。
 * 原则（说明书 02 / 06）：原 HTML 逐字节保留，只在父页面做
 *   1) iframe 独立加载      2) 同源只读读取状态    3) 生命周期与输入处理
 * 不注入脚本、不改 DOM、不模拟通关、不合并渲染器。
 */

let manifestCache = null;

export async function loadManifest(force = false) {
  if (manifestCache && !force) return manifestCache;
  const res = await fetch('manifests/maps.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`清单读取失败 ${res.status}`);
  manifestCache = await res.json();
  return manifestCache;
}

const adapterCache = new Map();
async function loadAdapter(relPath) {
  if (adapterCache.has(relPath)) return adapterCache.get(relPath);
  const mod = await import(new URL(`../${relPath}`, import.meta.url).href);
  const read = typeof mod.read === 'function' ? mod.read : (mod.default && mod.default.read);
  if (typeof read !== 'function') throw new Error(`适配器 ${relPath} 没有导出 read()`);
  adapterCache.set(relPath, read);
  return read;
}

const EMPTY = { ready: false, complete: null, safeToOfferTransition: false };

export class MapStage {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.host        iframe 容器
   * @param {object} opts.map              manifests.maps[i]
   * @param {(state:object)=>void} opts.onState  只读状态回调（已去重）
   * @param {(info:object)=>void} opts.onStatus  加载进度/错误
   */
  constructor({ host, map, onState, onStatus }) {
    this.host = host;
    this.map = map;
    this.onState = onState || (() => {});
    this.onStatus = onStatus || (() => {});
    this.frame = null;
    this.read = null;
    this.timer = null;
    this.lastKey = '';
    this.startedAt = 0;
    this.ready = false;
    this.destroyed = false;
    this.errorCount = 0;
  }

  async mount() {
    this.startedAt = performance.now();
    this.onStatus({ phase: 'loading', map: this.map });

    try {
      this.read = await loadAdapter(this.map.adapter);
    } catch (e) {
      this.onStatus({ phase: 'error', message: `适配器加载失败：${e.message}` });
      return;
    }
    if (this.destroyed) return;

    const iframe = document.createElement('iframe');
    iframe.title = this.map.title;
    iframe.src = this.map.entry;
    iframe.setAttribute('allow', 'autoplay; fullscreen; gamepad; xr-spatial-tracking');
    iframe.setAttribute('allowfullscreen', '');
    iframe.style.border = '0';
    this.host.appendChild(iframe);
    this.frame = iframe;

    iframe.addEventListener('load', () => {
      // load 事件只代表文档到了，不代表可玩；可玩只看适配器。
      this.onStatus({ phase: 'document', map: this.map });
    });

    this.timer = setInterval(() => this.poll(), 250);
    this.tickElapsed = setInterval(() => {
      if (this.ready || this.destroyed) return;
      const sec = Math.round((performance.now() - this.startedAt) / 1000);
      this.onStatus({ phase: 'loading', map: this.map, seconds: sec });
    }, 1000);
  }

  poll() {
    if (this.destroyed || !this.read || !this.frame) return;
    let state = EMPTY;
    try {
      state = this.read(this.frame.contentWindow) || EMPTY;
    } catch (e) {
      this.errorCount += 1;
      if (this.errorCount === 3) this.onStatus({ phase: 'adapter-error', message: String(e && e.message || e) });
      return;
    }
    const key = `${state.ready}|${state.complete}|${state.safeToOfferTransition}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    if (state.ready && !this.ready) {
      this.ready = true;
      clearInterval(this.tickElapsed);
      this.onStatus({ phase: 'ready', map: this.map, seconds: Math.round((performance.now() - this.startedAt) / 1000) });
      this.focusFrame();
    }
    this.onState(state);
  }

  focusFrame() {
    try { this.frame && this.frame.focus(); } catch (_) {}
  }

  /** 单次读取，用于父页面主动查询（例如刚打开队伍面板时） */
  peek() {
    if (!this.read || !this.frame) return EMPTY;
    try { return this.read(this.frame.contentWindow) || EMPTY; } catch (_) { return EMPTY; }
  }

  destroy() {
    this.destroyed = true;
    clearInterval(this.timer);
    clearInterval(this.tickElapsed);
    try { document.exitPointerLock && document.exitPointerLock(); } catch (_) {}
    if (this.frame) {
      try { this.frame.src = 'about:blank'; } catch (_) {}
      try { this.frame.remove(); } catch (_) {}
      this.frame = null;
    }
    this.host.innerHTML = '';
  }
}
