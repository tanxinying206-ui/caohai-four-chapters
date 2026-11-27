/**
 * 房间客户端。
 * 传输：EventSource 接服务端快照与事件（断线由浏览器自动重连），fetch POST 提交操作。
 * 约定：本地不做状态推断，一切以服务端快照为准（revision 单调递增，回滚直接丢弃）。
 */

import { uid } from './core.js';

export class RoomClient {
  constructor({ onSnapshot, onEvent, onStatus }) {
    this.onSnapshot = onSnapshot || (() => {});
    this.onEvent = onEvent || (() => {});
    this.onStatus = onStatus || (() => {});
    this.token = null;
    this.secret = null;
    this.code = null;
    this.seatId = null;
    this.runId = null;
    this.revision = -1;
    this.es = null;
    this.clockOffset = 0;
    this.errors = 0;
  }

  /* ------------------------------- 房间生命周期 ------------------------------ */

  async create(name) {
    return this._post('/api/room/create', { name });
  }

  async join(code, name) {
    return this._post('/api/room/join', { code: String(code || '').toUpperCase(), name });
  }

  async resume(code, secret) {
    return this._post('/api/room/resume', { code: String(code || '').toUpperCase(), secret });
  }

  async _post(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({ ok: false, code: 'BAD_RESPONSE', message: '服务没有返回 JSON' }));
    if (!data.ok) throw Object.assign(new Error(data.message || '操作失败'), { code: data.code, data });
    this.adopt(data);
    return data;
  }

  adopt(data) {
    this.token = data.token;
    this.secret = data.resumeSecret || this.secret;
    this.code = data.code;
    this.seatId = data.seatId;
    if (data.snapshot) this._applySnapshot(data.snapshot, true);
    this.connect();
  }

  /* ------------------------------- 事件流 ---------------------------------- */

  connect() {
    this.close();
    if (!this.token) return;
    this.onStatus('connecting');
    const es = new EventSource(`/api/events?token=${encodeURIComponent(this.token)}`);
    this.es = es;

    es.addEventListener('snapshot', (ev) => {
      this.errors = 0;
      const snap = JSON.parse(ev.data);
      this._applySnapshot(snap);
      this.onStatus('live');
    });

    es.addEventListener('event', (ev) => {
      const payload = JSON.parse(ev.data);
      this.onEvent(payload);
    });

    es.onerror = () => {
      this.errors += 1;
      this.onStatus('reconnecting');
      if (this.errors > 6) {
        this.onStatus('dead');
        this.close(true);
      }
    };
  }

  _applySnapshot(snap, force = false) {
    if (!force && typeof snap.revision === 'number' && snap.revision < this.revision) return; // 旧快照丢弃
    this.revision = snap.revision;
    this.runId = snap.runId;
    this.clockOffset = (snap.serverNow || Date.now()) - Date.now();
    this.onSnapshot(snap);
  }

  serverNow() {
    return Date.now() + this.clockOffset;
  }

  close(hard = false) {
    if (this.es) { try { this.es.close(); } catch (_) {} this.es = null; }
    if (hard) this.onStatus('dead');
  }

  /* ------------------------------- 操作 ------------------------------------ */

  async cmd(type, extra = {}) {
    const body = {
      token: this.token,
      type,
      requestId: uid(),
      runId: this.runId,
      ...extra
    };
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({ ok: false, code: 'BAD_RESPONSE', message: '服务没有返回 JSON' }));
    if (data.snapshot) this._applySnapshot(data.snapshot, true);
    if (!data.ok) throw Object.assign(new Error(data.message || '操作失败'), { code: data.code, data });
    return data;
  }

  reset() {
    this.close(true);
    this.token = null;
    this.code = null;
    this.seatId = null;
    this.revision = -1;
    this.runId = null;
  }
}
