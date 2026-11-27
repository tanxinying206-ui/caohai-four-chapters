'use strict';
/**
 * 草海四章 · 房间服务
 * ---------------------------------------------------------------
 * 零依赖 Node 服务，同时负责：
 *   1. 静态托管 game/ 目录（五张地图的原件按原始路径提供，同源，父页可只读读取状态）
 *   2. 房间状态机（创建 / 加入 / 恢复 / 选角互斥 / 准备 / 开局 / 小图完成 / 安全收尾 /
 *      个人探索截止 / 传送同意 / 终局预检 / 原子提交转场 / 快照）
 *
 * 传输层为 HTTPS + SSE（服务端推送）+ POST（客户端操作）。
 * 说明书推荐 WSS；本实现把语义集中在 applyCommand()，换成 WebSocket 只需替换
 * transport.js 一层，消息名、校验与幂等规则不变。
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');            // game/
const MANIFEST = path.join(ROOT, 'manifests', 'maps.json');
const PORT = Number(process.env.GAME_PORT || process.env.PORT || 8080);
const HOST = process.env.GAME_HOST || '0.0.0.0';
const PROTOCOL_VERSION = 3;
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const TICK_MS = 500;

/** 联调默认探索时长；可用环境变量覆盖，正式数值以 manifests/maps.json 的 coop.explorationSeconds 为准。 */
let defaultExplorationSeconds = Number(process.env.EXPLORATION_SECONDS || 0) || 60;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const uid = (n = 16) => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();
const clampName = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14) || '玩家';
const CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY34679';

function makeCode(len = 5) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return out;
}

async function readManifest() {
  const raw = await fsp.readFile(MANIFEST, 'utf8');
  return JSON.parse(raw);
}

/** 每次调用都重新读盘：负责人补上大地图后无需重启即可通过预检。 */
async function finalState() {
  try {
    const m = await readManifest();
    const f = m.final || {};
    if (!f.entry) return { status: 'pending', reason: 'final-map-pending', entry: null, sha256: null };
    const p = path.join(ROOT, f.entry);
    const st = await fsp.stat(p).catch(() => null);
    if (!st || !st.isFile()) return { status: 'missing-file', reason: 'final-file-missing', entry: f.entry, sha256: f.sha256 || null };
    return { status: 'ok', entry: f.entry, sha256: f.sha256 || null, sizeBytes: st.size, sharedObjective: f.sharedObjective || null };
  } catch (e) {
    return { status: 'error', reason: 'manifest-unreadable', message: String(e && e.message) };
  }
}

/* ------------------------------------------------------------------ */
/* 房间状态                                                            */
/* ------------------------------------------------------------------ */

/** @type {Map<string, Room>} */
const rooms = new Map();
/** code -> roomId */
const codes = new Map();
/** token -> {roomId, seatId} */
const tokens = new Map();
/** token -> Set<res> */
const streams = new Map();

function newSeat({ name, seatId }) {
  return {
    seatId,
    token: uid(18),
    resumeSecret: uid(18),
    name: clampName(name),
    heroId: null,
    ready: false,
    online: false,
    lastSeen: now(),
    joinedAt: now(),
    mapId: null,
    complete: null,          // null | { at }
    safe: null,              // null | { at }
    exploration: null,       // { startedAt, deadline }
    consent: false,
    consentAt: null,
    preflight: null,         // { attemptId, ok, reason, at }
    finalReady: false,
    seenRequests: new Set()
  };
}

function createRoom(hostName) {
  const roomId = uid(8);
  const room = {
    roomId,
    code: null,
    createdAt: now(),
    updatedAt: now(),
    revision: 0,
    phase: 'lobby',
    hostSeatId: null,
    runId: null,
    runSeq: 0,
    seats: [],
    config: { explorationSeconds: defaultExplorationSeconds, seatRetentionSeconds: 120 },
    transitionAttemptId: null,
    transitionId: null,
    finalInstanceId: null,
    blockReason: null,
    winner: null,
    windowClosedNotified: new Set()
  };
  do { room.code = makeCode(); } while (codes.has(room.code));
  codes.set(room.code, roomId);
  rooms.set(roomId, room);

  const seat = newSeat({ name: hostName, seatId: 'seat-1' });
  seat.seatId = `seat-${room.seats.length + 1}`;
  room.seats.push(seat);
  room.hostSeatId = seat.seatId;
  tokens.set(seat.token, { roomId, seatId: seat.seatId });
  touch(room);
  return { room, seat };
}

function touch(room) {
  room.updatedAt = now();
  room.revision += 1;
}

function findSeatByToken(room, token) {
  return room.seats.find((s) => s.token === token) || null;
}

/* --------------------------- 派生状态 ----------------------------- */

function gates(room) {
  const seats = room.seats;
  const filled = seats.length;
  const heroes = new Set(seats.map((s) => s.heroId).filter(Boolean));
  const allReady = filled === 4 && seats.every((s) => s.ready);
  const allComplete = filled === 4 && seats.every((s) => s.complete);
  const allSafe = filled === 4 && seats.every((s) => s.safe);
  const allWindowsClosed = filled === 4 && seats.every((s) => s.exploration && now() >= s.exploration.deadline);
  const consents = seats.filter((s) => s.consent).length;
  const allConsented = filled === 4 && consents === 4;
  const canStart = filled === 4 && heroes.size === 4 && allReady;
  const canConsent = room.phase === 'consent' && allComplete && allWindowsClosed;
  return { filled, heroes, allReady, allComplete, allSafe, allWindowsClosed, consents, allConsented, canStart, canConsent };
}

function snapshot(room, viewerSeatId = null) {
  const g = gates(room);
  return {
    type: 'snapshot',
    protocolVersion: PROTOCOL_VERSION,
    roomId: room.roomId,
    code: room.code,
    revision: room.revision,
    serverNow: now(),
    phase: room.phase,
    hostSeatId: room.hostSeatId,
    runId: room.runId,
    runSeq: room.runSeq,
    config: room.config,
    blockReason: room.blockReason,
    transitionAttemptId: room.transitionAttemptId,
    transitionId: room.transitionId,
    finalInstanceId: room.finalInstanceId,
    gates: {
      filled: g.filled,
      heroes: g.heroes.size,
      allReady: g.allReady,
      allComplete: g.allComplete,
      allWindowsClosed: g.allWindowsClosed,
      consents: g.consents,
      allConsented: g.allConsented,
      canStart: g.canStart,
      canConsent: g.canConsent
    },
    you: viewerSeatId,
    seats: room.seats.map((s) => ({
      seatId: s.seatId,
      name: s.name,
      heroId: s.heroId,
      ready: s.ready,
      online: s.online,
      mapId: s.mapId,
      complete: !!s.complete,
      completeAt: s.complete ? s.complete.at : null,
      safe: !!s.safe,
      exploration: s.exploration,
      consent: s.consent,
      finalReady: s.finalReady,
      preflight: s.preflight ? { ok: s.preflight.ok, reason: s.preflight.reason } : null
    }))
  };
}

/* --------------------------- 广播 -------------------------------- */

function sseWrite(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (_) { /* 客户端已断开 */ }
}

function broadcast(room, event = 'snapshot', data = null) {
  const payload = data || snapshot(room);
  for (const seat of room.seats) {
    const set = streams.get(seat.token);
    if (!set) continue;
    for (const res of set) sseWrite(res, event, event === 'snapshot' ? snapshot(room, seat.seatId) : payload);
  }
}

function broadcastEvent(room, name, extra = {}) {
  touch(room);
  const payload = { name, at: now(), revision: room.revision, ...extra };
  for (const seat of room.seats) {
    const set = streams.get(seat.token);
    if (!set) continue;
    for (const res of set) sseWrite(res, 'event', payload);
  }
  broadcast(room, 'snapshot');
  return payload;
}

/* --------------------------- 状态迁移 ---------------------------- */

function startRun(room) {
  room.runSeq += 1;
  room.runId = uid(10);
  room.phase = 'small_maps';
  room.transitionAttemptId = null;
  room.transitionId = null;
  room.finalInstanceId = null;
  room.blockReason = null;
  room.winner = null;
  room.windowClosedNotified.clear();
  for (const s of room.seats) {
    s.mapId = heroMap(room, s.heroId);
    s.complete = null;
    s.safe = null;
    s.exploration = null;
    s.consent = false;
    s.consentAt = null;
    s.preflight = null;
    s.finalReady = false;
    s.ready = false;
    s.seenRequests.clear();
  }
}

let mapCatalog = null;
async function getCatalog() {
  if (!mapCatalog) {
    const m = await readManifest();
    mapCatalog = { maps: m.maps || [], coop: m.coop || {} };
  }
  return mapCatalog;
}
function heroMap(room, heroId) {
  const found = mapCatalog && mapCatalog.maps.find((m) => m.heroId === heroId);
  return found ? found.mapId : null;
}

async function startPreflight(room) {
  room.phase = 'preflight';
  room.transitionAttemptId = uid(8);
  room.preflightStartedAt = now();
  for (const s of room.seats) { s.preflight = null; s.finalReady = false; }
  const fin = await finalState();
  broadcastEvent(room, 'preload-final', { attemptId: room.transitionAttemptId, final: fin });
}

function commitTransfer(room) {
  room.phase = 'committed';
  room.transitionId = uid(8);
  room.finalInstanceId = 'final-' + uid(6);
  room.blockReason = null;
  broadcastEvent(room, 'transfer-committed', {
    transitionId: room.transitionId,
    finalInstanceId: room.finalInstanceId
  });
}

async function evaluatePreflight(room) {
  const attemptId = room.transitionAttemptId;
  const results = room.seats.map((s) => (s.preflight && s.preflight.attemptId === attemptId ? s.preflight : null));
  if (results.some((r) => !r)) return;                        // 还差人
  const failed = room.seats.filter((s, i) => !results[i].ok);
  if (failed.length === 0) { commitTransfer(room); return; }

  room.phase = 'consent';
  room.blockReason = results.find((r) => !r.ok).reason || 'preflight-failed';
  broadcastEvent(room, 'preflight-failed', {
    attemptId,
    reasons: room.seats.map((s, i) => ({ seatId: s.seatId, ok: results[i].ok, reason: results[i].reason || null })),
    blockReason: room.blockReason
  });
}

/* --------------------------- 命令处理 ---------------------------- */

const ERR = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

/**
 * @returns {Promise<object>} { ok:true, snapshot, events? } | { ok:false, code, message }
 */
async function applyCommand(room, seat, body) {
  const type = String(body.type || '');
  const requestId = body.requestId ? String(body.requestId) : null;

  if (requestId) {
    if (seat.seenRequests.has(requestId)) return ERR('DUPLICATE', '重复请求已忽略（幂等）');
    seat.seenRequests.add(requestId);
    if (seat.seenRequests.size > 200) seat.seenRequests.delete(seat.seenRequests.values().next().value);
  }

  const runId = body.runId || null;
  if (runId && room.runId && runId !== room.runId) return ERR('STALE_RUN', '本局次已结束，请刷新房间快照');

  switch (type) {
    case 'SELECT_HERO': {
      if (room.phase !== 'lobby') return ERR('WRONG_PHASE', '已经开始，不能再改英雄');
      const heroId = String(body.heroId || '');
      const catalog = await getCatalog();
      if (!catalog.maps.some((m) => m.heroId === heroId)) return ERR('UNKNOWN_HERO', '没有这个英雄');
      const holder = room.seats.find((s) => s.heroId === heroId && s.seatId !== seat.seatId);
      if (holder) return ERR('HERO_TAKEN', `${holder.name} 已锁定该英雄`, { holder: holder.name });
      seat.heroId = heroId;
      seat.ready = false;
      touch(room);
      broadcast(room);
      return { ok: true };
    }
    case 'CLEAR_HERO': {
      if (room.phase !== 'lobby') return ERR('WRONG_PHASE', '已经开始，不能再改英雄');
      seat.heroId = null; seat.ready = false; touch(room); broadcast(room);
      return { ok: true };
    }
    case 'SET_READY': {
      if (room.phase !== 'lobby') return ERR('WRONG_PHASE', '已经开始');
      if (!seat.heroId) return ERR('NO_HERO', '先选英雄再准备');
      seat.ready = body.ready !== false;
      touch(room); broadcast(room);
      return { ok: true };
    }
    case 'START_SMALL_MAPS': {
      if (room.phase !== 'lobby') return ERR('WRONG_PHASE', '本局已开始');
      if (seat.seatId !== room.hostSeatId) return ERR('NOT_HOST', '只有房主可以开局');
      const g = gates(room);
      if (g.filled !== 4) return ERR('NOT_FULL', `还差 ${4 - g.filled} 位玩家`);
      if (g.heroes.size !== 4) return ERR('DUPLICATE_HERO', '四人必须是四个不同英雄');
      if (!g.allReady) return ERR('NOT_READY', '还有玩家未准备');
      await getCatalog();
      startRun(room);
      broadcastEvent(room, 'run-started', { runId: room.runId, runSeq: room.runSeq });
      return { ok: true };
    }
    case 'SMALL_MAP_COMPLETE': {
      if (room.phase !== 'small_maps' && room.phase !== 'consent') return ERR('WRONG_PHASE', `当前阶段 ${room.phase} 不接受完成上报`);
      if (seat.complete) return { ok: true, ignored: 'already-complete' };   // 幂等，不累加
      if (body.mapId && seat.mapId && body.mapId !== seat.mapId) return ERR('WRONG_MAP', '该地图不属于本席位');
      seat.complete = { at: now() };
      broadcastEvent(room, 'map-complete', { seatId: seat.seatId, heroId: seat.heroId });
      return { ok: true };
    }
    case 'SMALL_MAP_SAFE_FINISH': {
      if (!seat.complete) return ERR('NOT_COMPLETE', '主任务尚未完成，不能开始探索计时');
      if (seat.safe) return { ok: true, ignored: 'already-safe' };           // 截止时间不被重复报文延长
      seat.safe = { at: now() };
      const seconds = Number(room.config.explorationSeconds) || 60;
      seat.exploration = { startedAt: seat.safe.at, deadline: seat.safe.at + seconds * 1000 };
      broadcastEvent(room, 'exploration-started', { seatId: seat.seatId, exploration: seat.exploration, seconds });
      return { ok: true };
    }
    case 'SET_TRANSFER_CONSENT': {
      const g = gates(room);
      if (room.phase === 'committed' || room.phase === 'final' || room.phase === 'ended') return ERR('WRONG_PHASE', '已提交转场，不能撤回');
      if (!g.allComplete) return ERR('NOT_ALL_COMPLETE', '还有队友未完成主任务');
      if (!g.allWindowsClosed) return ERR('WINDOWS_OPEN', '还有队友的探索时间未结束');
      seat.consent = body.accepted !== false;
      seat.consentAt = seat.consent ? now() : null;
      if (!seat.consent) {
        // 撤回：本轮预检作废
        if (room.phase === 'preflight') {
          room.phase = 'consent';
          room.blockReason = null;
          broadcastEvent(room, 'consent-withdrawn', { seatId: seat.seatId });
          return { ok: true };
        }
        broadcastEvent(room, 'consent-changed', { seatId: seat.seatId, consent: false });
        return { ok: true };
      }
      broadcastEvent(room, 'consent-changed', { seatId: seat.seatId, consent: true });
      const g2 = gates(room);
      if (g2.allConsented && room.phase === 'consent') await startPreflight(room);
      return { ok: true };
    }
    case 'RETRY_PREFLIGHT': {
      const g = gates(room);
      if (room.phase !== 'consent') return ERR('WRONG_PHASE', '当前阶段不能重试预检');
      if (!g.allConsented || !g.allWindowsClosed) return ERR('NOT_READY', '门槛条件未满足');
      await startPreflight(room);
      return { ok: true };
    }
    case 'FINAL_PREFLIGHT_RESULT': {
      if (room.phase !== 'preflight') return ERR('WRONG_PHASE', '没有进行中的预检');
      if (body.attemptId !== room.transitionAttemptId) return ERR('STALE_ATTEMPT', '旧一轮预检结果已废弃');
      seat.preflight = {
        attemptId: body.attemptId,
        ok: body.ok === true,
        reason: body.ok === true ? null : String(body.reason || 'unknown'),
        at: now()
      };
      touch(room);
      broadcast(room);
      await evaluatePreflight(room);
      return { ok: true };
    }
    case 'FINAL_READY': {
      if (room.phase !== 'committed' && room.phase !== 'final') return ERR('WRONG_PHASE', '尚未提交转场');
      if (body.finalInstanceId && body.finalInstanceId !== room.finalInstanceId) return ERR('WRONG_INSTANCE', '不是同一个终局实例');
      seat.finalReady = true;
      touch(room);
      const allReady = room.seats.every((s) => s.finalReady);
      if (allReady && room.phase === 'committed') room.phase = 'final';
      broadcastEvent(room, 'final-ready', { seatId: seat.seatId, allReady });
      return { ok: true };
    }
    case 'RESTART_ROOM': {
      if (seat.seatId !== room.hostSeatId) return ERR('NOT_HOST', '只有房主可以重开');
      if (room.phase === 'committed' || room.phase === 'final') return ERR('WRONG_PHASE', '终局进行中不能重开');
      room.phase = 'lobby';
      room.runId = null;
      for (const s of room.seats) {
        s.mapId = null; s.complete = null; s.safe = null; s.exploration = null;
        s.consent = false; s.preflight = null; s.finalReady = false; s.ready = false;
      }
      room.blockReason = null;
      broadcastEvent(room, 'room-restarted', {});
      return { ok: true };
    }
    case 'LEAVE_ROOM': {
      if (room.phase === 'committed' || room.phase === 'final') return ERR('WRONG_PHASE', '终局进行中不能离开');
      const i = room.seats.findIndex((s) => s.seatId === seat.seatId);
      if (i >= 0) {
        tokens.delete(room.seats[i].token);
        room.seats.splice(i, 1);
      }
      if (room.hostSeatId === seat.seatId && room.seats.length) room.hostSeatId = room.seats[0].seatId;
      if (!room.seats.length) { rooms.delete(room.roomId); codes.delete(room.code); return { ok: true }; }
      room.phase = 'lobby';
      room.runId = null;
      broadcastEvent(room, 'seat-left', { seatId: seat.seatId });
      return { ok: true };
    }
    default:
      return ERR('UNKNOWN_COMMAND', `未知操作 ${type}`);
  }
}

/* --------------------------- 心跳 / 时钟 -------------------------- */

setInterval(() => {
  const t = now();
  for (const [roomId, room] of rooms) {
    if (t - room.updatedAt > ROOM_TTL_MS) {
      for (const s of room.seats) tokens.delete(s.token);
      codes.delete(room.code);
      rooms.delete(roomId);
      continue;
    }
    let changed = false;
    const g = gates(room);
    // 探索窗口到期：给每个席位一次通知，并在全部到期后开放同意
    for (const s of room.seats) {
      if (!s.exploration) continue;
      const closed = t >= s.exploration.deadline;
      if (closed && !room.windowClosedNotified.has(s.seatId)) {
        room.windowClosedNotified.add(s.seatId);
        sseWriteToSeat(room, s, 'event', { name: 'exploration-window-closed', seatId: s.seatId, at: t, revision: room.revision });
        changed = true;
      }
    }
    if ((room.phase === 'small_maps') && g.allComplete && g.allWindowsClosed) {
      room.phase = 'consent';
      room.blockReason = null;
      broadcastEvent(room, 'consent-open', {});
      changed = false;
    }
    // 预检超时：有人没回报（掉线/页面被切走）时不要卡死，退回同意阶段并保留完成状态
    if (room.phase === 'preflight' && room.preflightStartedAt && t - room.preflightStartedAt > 15000) {
      room.phase = 'consent';
      room.blockReason = 'preflight-timeout';
      broadcastEvent(room, 'preflight-failed', { attemptId: room.transitionAttemptId, blockReason: 'preflight-timeout' });
    }
    if (changed) broadcast(room);
  }
}, TICK_MS).unref?.();

function sseWriteToSeat(room, seat, event, data) {
  const set = streams.get(seat.token);
  if (!set) return;
  for (const res of set) sseWrite(res, event, data);
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

function sendJSON(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.resolve(ROOT, '.' + rel);
  if (!target.startsWith(ROOT + path.sep) && target !== ROOT) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  const publicPath = path.relative(ROOT, target).split(path.sep).join('/');
  const publicAsset = /^(app|adapters|manifests|maps)\//.test(publicPath) &&
    Object.hasOwn(MIME, path.extname(target).toLowerCase());
  if (!publicAsset && publicPath !== 'index.html' && publicPath !== 'robots.txt') {
    res.writeHead(404); res.end('404'); return;
  }
  const stat = await fsp.stat(target).catch(() => null);
  if (!stat || stat.isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404'); return; }

  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }

  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'ETag': etag,
    // 地图原件按 SHA-256 定版；HTML 用 ETag 协商（换图不会读到旧版），其余静态资源可短缓存
    'Cache-Control': rel.startsWith('/maps/') && !rel.endsWith('.html') ? 'public, max-age=86400' : 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  /* req.url 如果以 // 开头会被当成协议相对地址，new URL 直接抛 Invalid URL，
     整个进程跟着挂掉。这类请求可能来自拼错的探针地址，不该有权带走服务。 */
  let rawUrl = req.url || '/';
  if (rawUrl.startsWith('//')) rawUrl = '/' + rawUrl.replace(/^\/+/, '');
  let url;
  try {
    url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
  } catch (_) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const p = url.pathname;

  try {
    if (p === '/api/health') return sendJSON(res, 200, { ok: true, serverNow: now(), protocolVersion: PROTOCOL_VERSION, rooms: rooms.size });

    if (p === '/api/events' && req.method === 'GET') {
      const token = url.searchParams.get('token') || '';
      const binding = tokens.get(token);
      const room = binding && rooms.get(binding.roomId);
      const seat = room && findSeatByToken(room, token);
      if (!seat) return sendJSON(res, 401, { ok: false, code: 'BAD_TOKEN', message: '会话已失效，请重新加入房间' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(': connected\n\n');
      if (!streams.has(token)) streams.set(token, new Set());
      streams.get(token).add(res);
      seat.online = true;
      seat.lastSeen = now();

      sseWrite(res, 'snapshot', snapshot(room, seat.seatId));
      broadcast(room, 'snapshot');

      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 20000);
      req.on('close', () => {
        clearInterval(hb);
        const set = streams.get(token);
        if (set) {
          set.delete(res);
          if (!set.size) streams.delete(token);
        }
        if (seat) {
          seat.lastSeen = now();
          if (!streams.has(token)) {
            seat.online = false;
            touch(room);
            broadcastEvent(room, 'seat-offline', { seatId: seat.seatId });
          }
        }
      });
      return;
    }

    if (p === '/api/room/create' && req.method === 'POST') {
      const body = await readBody(req);
      await getCatalog();
      const { room, seat } = createRoom(body.name);
      return sendJSON(res, 200, {
        ok: true,
        code: room.code,
        roomId: room.roomId,
        seatId: seat.seatId,
        token: seat.token,
        resumeSecret: seat.resumeSecret,
        snapshot: snapshot(room, seat.seatId)
      });
    }

    if (p === '/api/room/join' && req.method === 'POST') {
      const body = await readBody(req);
      const code = String(body.code || '').toUpperCase().trim();
      const room = rooms.get(codes.get(code));
      if (!room) return sendJSON(res, 404, { ok: false, code: 'NO_ROOM', message: '房间不存在或已过期' });
      if (room.phase !== 'lobby') return sendJSON(res, 409, { ok: false, code: 'RUNNING', message: '该房间已经开局' });
      if (room.seats.length >= 4) return sendJSON(res, 409, { ok: false, code: 'ROOM_FULL', message: '房间已满' });
      const seat = newSeat({ name: body.name, seatId: '' });
      seat.seatId = `seat-${room.seats.length + 1}`;
      room.seats.push(seat);
      tokens.set(seat.token, { roomId: room.roomId, seatId: seat.seatId });
      await getCatalog();
      broadcastEvent(room, 'seat-joined', { seatId: seat.seatId, name: seat.name });
      return sendJSON(res, 200, {
        ok: true, code: room.code, roomId: room.roomId, seatId: seat.seatId,
        token: seat.token, resumeSecret: seat.resumeSecret, snapshot: snapshot(room, seat.seatId)
      });
    }

    if (p === '/api/room/resume' && req.method === 'POST') {
      const body = await readBody(req);
      const code = String(body.code || '').toUpperCase().trim();
      const room = rooms.get(codes.get(code));
      if (!room) return sendJSON(res, 404, { ok: false, code: 'NO_ROOM', message: '房间不存在或已过期' });
      const seat = room.seats.find((s) => s.resumeSecret === body.secret);
      if (!seat) return sendJSON(res, 403, { ok: false, code: 'BAD_SECRET', message: '恢复凭据无效' });
      // 换新 token，旧连接自然失效
      tokens.delete(seat.token);
      seat.token = uid(18);
      tokens.set(seat.token, { roomId: room.roomId, seatId: seat.seatId });
      seat.online = false;
      touch(room);
      broadcast(room);
      return sendJSON(res, 200, {
        ok: true, code: room.code, roomId: room.roomId, seatId: seat.seatId,
        token: seat.token, resumeSecret: seat.resumeSecret, snapshot: snapshot(room, seat.seatId)
      });
    }

    if (p === '/api/cmd' && req.method === 'POST') {
      const body = await readBody(req);
      const binding = tokens.get(String(body.token || ''));
      const room = binding && rooms.get(binding.roomId);
      const seat = room && findSeatByToken(room, body.token);
      if (!room || !seat) return sendJSON(res, 401, { ok: false, code: 'BAD_TOKEN', message: '会话已失效，请重新加入房间' });
      seat.online = true;
      seat.lastSeen = now();
      const out = await applyCommand(room, seat, body);
      const code = out.ok ? 200 : 400;
      return sendJSON(res, code, { ...out, serverNow: now(), snapshot: out.ok ? snapshot(room, seat.seatId) : snapshot(room, seat.seatId) });
    }

    if (p.startsWith('/api/')) return sendJSON(res, 404, { ok: false, code: 'NO_API', message: '接口不存在' });

    return await serveStatic(req, res, p);
  } catch (e) {
    return sendJSON(res, 500, { ok: false, code: 'SERVER_ERROR', message: String(e && e.message || e) });
  }
});

/* ------------------------------------------------------------------ */
/* 最后的嗡鸣 · 联机房间（WebSocket）                                  */
/* 大地图进门后的那一关由 server/tlh/hub.js 托管，房间以代码为键，      */
/* 四个人连同一间房就真的在同一局里。                                   */
/* ------------------------------------------------------------------ */

const ws = require('./ws.js');
const tlh = require('./tlh/hub.js');

const tlhWs = ws.attach(server, {
  path: '/ws/tlh',
  onConnection(conn, url) {
    const code = url.searchParams.get('room') || 'DEMO';
    const name = url.searchParams.get('name') || '';
    const hub = tlh.getRoom(code);
    hub.join(conn, name);
    conn.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch (_) { return; }
      if (!msg || typeof msg !== 'object' || !msg.t) return;
      hub.command(conn, msg);
    });
    conn.on('close', () => hub.leave(conn));
  }
});

/**
 * 端口被占用时自动往后试一个，避免"双击了没反应"。
 * 打包版最常遇到的失败就是 8080 已经被别的程序（或上一次没关的窗口）占着。
 */
function listenWithFallback(startPort, host, maxTries = 20) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const attempt = () => {
      const onError = (err) => {
        server.removeListener('error', onError);
        if (err && err.code === 'EADDRINUSE' && port - startPort < maxTries) {
          console.log(`  端口 ${port} 被占用，改试 ${port + 1}`);
          port += 1;
          setImmediate(attempt);
          return;
        }
        reject(err);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.removeListener('error', onError);
        resolve(port);
      });
    };
    attempt();
  });
}

/** 只在打包版双击启动时调用（GAME_OPEN=1）；npm start 不弹浏览器 */
function openBrowser(url) {
  const { spawn } = require('node:child_process');
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '""', url], {
        detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (_) { /* 打不开也不要紧，地址已经打印在窗口里 */ }
}

async function start() {
  const catalog = await getCatalog();
  if (!process.env.EXPLORATION_SECONDS && catalog.coop && Number(catalog.coop.explorationSeconds)) {
    defaultExplorationSeconds = Number(catalog.coop.explorationSeconds);
  }
  const port = await listenWithFallback(PORT, HOST);
  const nets = require('node:os').networkInterfaces();
  const ips = Object.values(nets).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
  console.log(`草海四章 · 房间服务已启动`);
  console.log(`  本机   http://localhost:${port}`);
  for (const ip of ips) console.log(`  局域网 http://${ip}:${port}`);
  console.log(`  房间服务同端口：/api/health /api/events /api/cmd`);
  if (process.env.GAME_OPEN === '1') openBrowser(`http://127.0.0.1:${port}`);
  return port;
}

module.exports = { server, start, applyCommand, rooms, codes, tokens, snapshot, createRoom, gates, finalState };

if (require.main === module) start();
