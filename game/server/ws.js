'use strict';
/**
 * 零依赖 WebSocket（RFC 6455）服务端
 * ------------------------------------------------------------------
 * 只做本项目用得到的部分，够跑四人同场：
 *   - 握手（Sec-WebSocket-Accept）
 *   - 文本帧收发、分片重组、ping/pong、close
 *   - 客户端帧必须带掩码（浏览器一定会带），服务端发出的帧不加掩码
 * 不支持扩展协商（permessage-deflate 等），握手时也不会回它们。
 */

const crypto = require('node:crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1 << 20; // 1 MB，足够，且防止恶意大包

const OP = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/** 组帧：服务端 → 客户端，不加掩码 */
function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class Conn {
  constructor(socket, req) {
    this.socket = socket;
    this.req = req;
    this.alive = true;
    this.closed = false;
    this._buf = Buffer.alloc(0);
    this._fragOp = 0;
    this._frag = [];
    this._handlers = { message: [], close: [] };
    this._pingAt = Date.now();

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', () => this.terminate());
    socket.on('close', () => this._fireClose());
    setImmediate(() => socket.resume());
  }

  on(evt, fn) {
    (this._handlers[evt] || (this._handlers[evt] = [])).push(fn);
    return this;
  }

  _emit(evt, arg) {
    for (const fn of this._handlers[evt] || []) {
      try { fn(arg); } catch (e) { console.error('[ws] handler', e && e.message); }
    }
  }

  _onData(chunk) {
    this._pingAt = Date.now();
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    for (;;) {
      const frame = this._readFrame();
      if (!frame) break;
      this._handleFrame(frame);
      if (this.closed) break;
    }
  }

  /** 从缓冲里取一帧；不够就返回 null 等下一批数据 */
  _readFrame() {
    const b = this._buf;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (b.length < off + 2) return null;
      len = b.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (b.length < off + 8) return null;
      const big = b.readBigUInt64BE(off);
      if (big > BigInt(MAX_PAYLOAD)) { this.terminate(); return null; }
      len = Number(big);
      off += 8;
    }
    if (len > MAX_PAYLOAD) { this.terminate(); return null; }
    if (!masked) {
      // 浏览器必须加掩码；对端不加掩码说明不是浏览器，直接断
      this.terminate();
      return null;
    }
    if (b.length < off + 4 + len) return null;
    const mask = b.subarray(off, off + 4);
    off += 4;
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = b[off + i] ^ mask[i & 3];
    this._buf = b.subarray(off + len);
    return { fin, opcode, payload };
  }

  _handleFrame({ fin, opcode, payload }) {
    if (opcode === OP.PING) { this._write(OP.PONG, payload); return; }
    if (opcode === OP.PONG) return;
    if (opcode === OP.CLOSE) {
      this._write(OP.CLOSE, Buffer.alloc(0));
      this.terminate();
      return;
    }
    if (opcode === OP.CONT) {
      this._frag.push(payload);
      if (fin) {
        const full = Buffer.concat(this._frag);
        const op = this._fragOp;
        this._frag = [];
        this._fragOp = 0;
        if (op === OP.TEXT) this._emit('message', full.toString('utf8'));
      }
      return;
    }
    if (opcode === OP.TEXT || opcode === OP.BINARY) {
      if (!fin) {
        this._fragOp = opcode;
        this._frag = [payload];
        return;
      }
      if (opcode === OP.TEXT) this._emit('message', payload.toString('utf8'));
      return;
    }
  }

  _write(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    try { this.socket.write(encodeFrame(opcode, payload)); } catch (_) { this.terminate(); }
  }

  send(obj) {
    const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
    this._write(OP.TEXT, Buffer.from(text, 'utf8'));
  }

  ping() {
    this._write(OP.PING, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this._write(OP.CLOSE, body);
    this.terminate();
  }

  terminate() {
    if (this.closed) return;
    this.closed = true;
    this.alive = false;
    try { this.socket.destroy(); } catch (_) { /* 已断 */ }
    this._fireClose();
  }

  _fireClose() {
    if (this._closeFired) return;
    this._closeFired = true;
    this.closed = true;
    this._emit('close');
  }
}

/**
 * 把 WebSocket 挂到已有的 http.Server 上。
 * @param {import('node:http').Server} server
 * @param {{ path?: string, onConnection: (conn: Conn, url: URL) => void, onUpgradeFail?: (req: any) => void }} opts
 */
function attach(server, opts = {}) {
  const pathname = opts.path || '/ws';
  const conns = new Set();

  server.on('upgrade', (req, socket) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (_) {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    if (url.pathname !== pathname || upgrade !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
    );
    const conn = new Conn(socket, req);
    conn.url = url;
    conns.add(conn);
    conn.on('close', () => conns.delete(conn));
    conn._pingAt = Date.now();
    opts.onConnection(conn, url);
  });

  // 心跳：25 秒没收到任何数据就 ping，再 10 秒还没动静就断
  const timer = setInterval(() => {
    const t = Date.now();
    for (const conn of conns) {
      if (t - conn._pingAt > 35000) { conn.terminate(); continue; }
      if (t - conn._pingAt > 20000) conn.ping();
    }
  }, 10000);
  timer.unref?.();

  return {
    connections: conns,
    closeAll() {
      clearInterval(timer);
      for (const c of conns) c.close(1001, 'server closing');
    }
  };
}

module.exports = { attach, Conn, encodeFrame, acceptKey };
