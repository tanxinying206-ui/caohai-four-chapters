'use strict';
/**
 * 最后的嗡鸣 · 联机大厅（把 Room 挂到 8080 的 WebSocket 上）
 * ------------------------------------------------------------------
 * 一个房间号对应一个 Hub，Hub 里跑一个权威 Room：
 *   浏览器只发"意图"（input / hold / jump / choose / ready / role / start …），
 *   房间自己算位置、瓶盖、淘汰、胜负，然后按 SNAPSHOT_HZ 广播整份状态。
 * 人手不足 4 时，开局前会补 AI 队友（逻辑照搬客户端原来的 aiTick），
 * 所以一个人进门也能玩，两个人进门就是 2 人 + 2 AI。
 */

const { Room, RULES, CAP_POINTS, STATION, CONSOLE_TRIGGER, LAYERS } = require('./game.js');

const AI_NAMES = ['蜂伴', '甲伴', '蝇伴'];
const MAX_SOCKETS = 4;
const EMPTY_TTL_MS = 3 * 60 * 1000;   // 一个空房间留多久，方便掉线重连
const ROOMS_TTL_MS = 6 * 60 * 60 * 1000;

const rooms = new Map();   // code -> Hub

const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);

class Hub {
  constructor(code) {
    this.code = code;
    this.createdAt = Date.now();
    this.emptySince = 0;
    this.members = new Map();   // conn -> member
    this.ai = [];
    this.seq = 0;
    this.io = {
      to: () => ({
        emit: (evt, payload) => this.broadcast(evt, payload)
      })
    };
    this.room = new Room(this.io, { timeScale: 1, channel: 'tlh' });
    this.aiTimer = setInterval(() => this.aiTick(), 100);
    this.aiTimer.unref?.();
  }

  /* ---------------------------------------------------------------- 广播 */
  broadcast(evt, payload) {
    let text;
    try {
      text = JSON.stringify({ t: evt, d: payload });
    } catch (e) {
      console.error('[tlh] 序列化失败', e && e.message);
      return;
    }
    for (const conn of this.members.keys()) conn.send(text);
  }

  sendTo(conn, evt, payload) {
    conn.send(JSON.stringify({ t: evt, d: payload }));
  }

  /* ---------------------------------------------------------------- 进出 */
  join(conn, name) {
    if (this.members.has(conn)) return;
    if (this.members.size >= MAX_SOCKETS) {
      this.sendTo(conn, 'rejected', { reason: '这间房已经满四个座位了' });
      setTimeout(() => conn.close(1000, 'full'), 60);
      return;
    }
    const id = `p${++this.seq}`;
    const label = cleanName(name) || `玩家${this.members.size + 1}`;
    const sock = { id, join() {} };
    let player = this.room.addPlayer(sock, label);

    /* 座位被 AI 占着，而真人来了：大厅阶段让 AI 起身，把位置腾给真人 */
    if (!player && this.room.phase === 'lobby' && this.ai.length) {
      const ai = this.ai.pop();
      this.room.removePlayer(ai.id);
      player = this.room.addPlayer(sock, label);
    }
    if (!player) {
      this.sendTo(conn, 'rejected', { reason: '这局已经四个人了，等下一局再进来' });
      setTimeout(() => conn.close(1000, 'full'), 60);
      return;
    }

    const member = { id, name: label, conn, player };
    this.members.set(conn, member);
    this.emptySince = 0;

    this.sendTo(conn, 'connected', id);
    this.sendTo(conn, 'hello', { id, rules: RULES, scale: 1 });
    this.sendTo(conn, 'joined', { id, name: label, index: player.index });
    this.sendTo(conn, 'state', this.room.serialize(Date.now()));
    this.broadcast('notice', { text: `${label} 进场` });
    console.log(`[tlh] ${this.code} + ${id} ${label} (${this.members.size}/4)`);
  }

  leave(conn) {
    const member = this.members.get(conn);
    if (!member) return;
    this.members.delete(conn);
    this.room.removePlayer(member.id);
    this.broadcast('notice', { text: `${member.name} 离场` });
    console.log(`[tlh] ${this.code} - ${member.id} (${this.members.size}/4)`);
    if (this.members.size === 0) {
      this.emptySince = Date.now();
      this.dropAI();
    }
  }

  /* ---------------------------------------------------------------- 开局补 AI */
  fillAI() {
    const need = RULES.PLAYER_COUNT - this.room.order.length;
    if (need <= 0) return;
    for (let i = 0; i < need; i++) {
      const name = AI_NAMES[i] || `同伴${i + 1}`;
      const sock = { id: `ai-${this.code}-${i + 1}`, join() {} };
      const p = this.room.addPlayer(sock, name);
      p.isAI = true;
      this.ai.push(p);
      // 角色不撞车：AI 优先挑没人要的
      const free = ROLES_FREE(this.room, p.id);
      if (free) this.room.selectRole(p.id, free);
      this.room.setReady(p.id, true);
    }
  }

  dropAI() {
    for (const p of this.ai) this.room.removePlayer(p.id);
    this.ai = [];
  }

  /* ---------------------------------------------------------------- 指令 */
  command(conn, msg) {
    const member = this.members.get(conn);
    if (!member) return;
    const p = this.room.players.get(member.id);
    if (!p) return;
    const r = this.room;
    switch (msg.t) {
      case 'join': {
        const name = cleanName(msg.name);
        if (name && name !== p.name) {
          p.name = name;
          member.name = name;
          this.broadcast('state', r.serialize(Date.now()));
        }
        break;
      }
      case 'input':
        r.setInput(p, Number(msg.x) || 0, Number(msg.z) || 0);
        break;
      case 'hold':
        r.handleHold(p, msg.kind, msg.id == null ? null : msg.id, !!msg.down);
        break;
      case 'ability':
        r.useAbility(p);
        break;
      case 'jump':
        r.jump(p, msg.side == null ? null : msg.side);
        break;
      case 'choose':
        r.chooseSide(p, msg.side);
        break;
      case 'ready':
        r.setReady(p.id, !!msg.v);
        break;
      case 'role': {
        const res = r.selectRole(p.id, msg.roleId);
        if (!res.ok) this.sendTo(conn, 'notice', { text: res.message || '这个角色已经有人了' });
        break;
      }
      case 'start': {
        if (r.phase === 'playing') break;
        this.fillAI();
        const res = r.start(p.id, { solo: !!msg.solo });
        if (!res.ok) this.sendTo(conn, 'notice', { text: res.message || '还不能开始' });
        else this.broadcast('notice', { text: '开局' });
        break;
      }
      case 'pick':
        r.selectChallenger(p.id, msg.id);
        break;
      case 'rescue':
        r.chooseRescue(p.id, !!msg.accept);
        break;
      case 'restart': {
        if (r.phase === 'playing') break;
        for (const q of this.ai) r.setReady(q.id, true);
        for (const m of this.members.values()) r.setReady(m.id, true);
        this.fillAI();
        r.start(p.id, {});
        break;
      }
      case 'quit':
        r.resetToLobby();
        this.dropAI();
        this.broadcast('ended', {});
        this.broadcast('state', r.serialize(Date.now()));
        break;
      default:
        break;
    }
  }

  /* ---------------------------------------------------------------- AI */
  aiTick() {
    const r = this.room;
    if (!this.ai.length) return;
    if (r.phase !== 'playing') {
      for (const p of this.ai) r.setInput(p, 0, 0);
      if (r.phase === 'lobby') {
        for (const p of this.ai) if (!p.ready) r.setReady(p.id, true);
      }
      return;
    }
    const dead = r.deadRevivable();
    for (const p of this.ai) {
      if (!p.alive || p.eliminated) {
        r.setInput(p, 0, 0);
        continue;
      }
      if (p.hold || p.rooted) {
        r.setInput(p, 0, 0);
        continue;
      }
      if (p.isChallenger) {
        this.aiChallenger(p, r);
        continue;
      }
      let tx, tz, action;
      const cost = RULES.REVIVE_COST || 2;
      if (dead.length && r.station.stored >= cost) {
        tx = STATION.x;
        tz = STATION.z;
        action = 'revive';
      } else if ((p.carryCount || 0) > 0) {
        tx = STATION.x;
        tz = STATION.z;
        action = 'store';
      } else {
        let best = null, bd = Infinity;
        for (const c of r.caps) {
          if (c.state !== 'active') continue;
          if (c.claimedBy && c.claimedBy !== p.id) continue;
          const pt = CAP_POINTS[c.pointIndex];
          const d = Math.hypot(pt.x - p.x, pt.z - p.z);
          if (d < bd) { bd = d; best = { c, pt }; }
        }
        if (!best) {
          r.setInput(p, 0, 0);
          continue;
        }
        tx = best.pt.x;
        tz = best.pt.z;
        action = { kind: 'cap', id: best.c.id };
      }
      const reach = action === 'revive' || action === 'store' ? 2 : 1.35;
      if (Math.hypot(tx - p.x, tz - p.z) < reach) {
        r.setInput(p, 0, 0);
        if (typeof action === 'string') r.handleHold(p, action, null, true);
        else r.handleHold(p, 'cap', action.id, true);
      } else {
        const [mx, mz] = this.steer(p, tx, tz);
        r.setInput(p, mx, mz);
      }
    }
  }

  // 绕开下沉的农药雾沟
  steer(p, tx, tz) {
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-3) return [0, 0];
    if (Math.abs(p.z) < 5.2 && tx > -27) return [0, tz >= 0 ? 1 : -1];
    return [dx / d, dz / d];
  }

  aiChallenger(p, r) {
    const L = r.layer;
    const idx = Math.max(1, Math.min(RULES.LAYER_COUNT, L.index));
    const LY = LAYERS[idx - 1];
    let tx, tz = -1.4;
    if (r.consoleUnlocked) {
      tx = CONSOLE_TRIGGER.x;
      tz = CONSOLE_TRIGGER.z;
    } else if (L.phase === 'dropping' || L.phase === 'clear') {
      tx = (idx < RULES.LAYER_COUNT ? LAYERS[idx].deck.minX : 45.7) + 0.9;
    } else {
      tx = LY.x + 6.7;
      if (p.x < LY.x + 3.4 && Math.abs(p.z + 1.4) > 0.4) tx = p.x;
    }
    const d = Math.hypot(tx - p.x, tz - p.z);
    if (d < 0.4) {
      r.setInput(p, 0, 0);
      if (r.consoleUnlocked) r.handleHold(p, 'console', null, true);
    } else {
      r.setInput(p, (tx - p.x) / d, (tz - p.z) / d);
    }
  }

  dispose() {
    clearInterval(this.aiTimer);
    clearInterval(this.room.loop);
    this.ai = [];
    this.members.clear();
  }
}

/** 给 AI 挑一个当前没人占的角色，挑不到就用默认 */
function ROLES_FREE(room, selfId) {
  const { ROLES } = require('./game.js');
  const taken = new Set();
  for (const p of room.players.values()) if (p.id !== selfId && p.roleId) taken.add(p.roleId);
  const free = ROLES.find((r) => !taken.has(r.id));
  return free ? free.id : null;
}

/* ---------------------------------------------------------------- 对外 */
function getRoom(code) {
  const key = String(code || 'demo').toUpperCase().slice(0, 8);
  let hub = rooms.get(key);
  if (!hub) {
    hub = new Hub(key);
    rooms.set(key, hub);
    console.log(`[tlh] 建房 ${key}`);
  }
  return hub;
}

/** 定期回收空房 */
const sweeper = setInterval(() => {
  const t = Date.now();
  for (const [code, hub] of rooms) {
    const stale = hub.members.size === 0 && hub.emptySince && t - hub.emptySince > EMPTY_TTL_MS;
    const tooOld = t - hub.createdAt > ROOMS_TTL_MS;
    if (stale || tooOld) {
      hub.dispose();
      rooms.delete(code);
      console.log(`[tlh] 回收 ${code}`);
    }
  }
}, 30000);
sweeper.unref?.();

module.exports = { getRoom, rooms };
