'use strict';
/**
 * 最后的嗡鸣 · 权威房间（服务端）
 * ------------------------------------------------------------------
 * 本文件由 game/maps/final-world/runtime/mini.html 的三个打包分区原样切出，
 * 未改一行逻辑：
 *   shared/config.js    RULES / ROLES / STATION / CAP_POINTS / LAYERS / 地形与碰撞
 *   public/js/world.js  CAP_LAYOUT / CAP_CENTER / capSaturation（纯数据）
 *   server/game.js      Room —— 原作者写好的权威房间，本来就带在包里
 * 切出来之后浏览器只负责渲染与预测，房间状态由这里单点决定。
 */

  var RULES = {
    PLAYER_COUNT: 4,
    LAYER_COUNT: 5,
    CHOICE_SECONDS: 6,
    // 进入等待区后的选择倒计时
    DROP_DELAY_MS: 1400,
    // 锁定后到方块掉落的时间（动画预备）
    TABLE_FALL_MS: 900,
    // 方块掉落动画时长
    REVIVE_SECONDS: 20,
    // 死亡后救援倒计时
    REVIVE_HOLD_MS: 2e3,
    // 长按 E 复活队友
    PICKUP_HOLD_MS: 1e3,
    // 拾取瓶盖
    STORE_HOLD_MS: 1e3,
    // 存入瓶盖
    CONSOLE_HOLD_MS: 2e3,
    // 长按 E 关闭农药车
    CAPS_ON_MAP: 2,
    // 地图同时存在的瓶盖数量
    CAP_RESPAWN_SECONDS: 12,
    // 瓶盖被拾取后重新刷新的时间
    CARRY_LIMIT: 2,
    // 每人最多携带 2 枚瓶盖（开局配 1 枚）
    START_CAPS: 1,
    // 开局每人配 1 枚瓶盖
    REVIVE_COST: 2,
    // 复活需要 2 枚瓶盖，必须同伴协助凑齐
    STATION_CAPACITY: 2,
    // 复活台储存上限
    // 选错后的子弹时间：先进入抉择，玩家选“否”才完整播放坠落
    BULLET_MS: 10000,
    // 子弹时间长度（真实时间），期间弹出是否救援抉择
    BULLET_SCALE: 0.22,
    // 子弹时间内客户端动画速度倍率
    FALL_PLAY_MS: 1500,
    // 选“否”后完整坠落动画时长，播完才进死亡结算
    SAFE_PROBABILITY: 0.38,
    // 最低安全概率 38%
    SAFE_PROBABILITY_START: 0.74,
    // 首层较宽松，之后逐层降低
    SAFE_PROBABILITY_STEP: 0.09,
    DRAW_PAUSE_MS: 3e3,
    // 抽取：画面暂停（文档要求 3 秒）
    DRAW_CYCLE_MS: 1800,
    // 抽取：头像轮换
    DRAW_RESULT_MS: 1500,
    // 抽取：结果停留
    MOVE_SPEED: 4.2,
    GRAVITY: 24,
    JUMP_SPEED: 9.2,
    // Space 起跳初速度：约 0.77s 滞空、1.77m 跳高（服务器权威）
    JUMP_CUT: 0.45,
    // 松开 Space 时上升速度的衰减（短跳/长跳）
    JUMP_FORWARD: 8.6,
    // 起跳时朝前方(+X)的水平速度，用于跨越甲板到石台的间隙
    COYOTE_MS: 120,
    // 离开平台后仍可起跳的宽限
    LAND_EPS: 0.14,
    // 落地判定：脚底与平台顶面允许误差
    KILL_Y: -3,
    // 掉出世界的最低判死高度
    TICK_HZ: 30,
    SNAPSHOT_HZ: 12
  };
  var ROLES = [
    {
      id: "bee",
      name: "\u4E2D\u534E\u871C\u8702",
      short: "\u871C\u8702",
      color: "#f2b134",
      ability: "\u82B1\u6E90\u611F\u77E5",
      abilityType: "active",
      cooldown: 15,
      radius: 0.4,
      desc: "\u6309 F \u611F\u77E5\u6700\u8FD1\u7684\u74F6\u76D6\u65B9\u5411\uFF0C\u4E00\u9053\u5149\u67F1\u4E3A\u4F60\u6307\u8DEF\u3002",
      detail: "\u4E3B\u52A8 \xB7 15 \u79D2\u51B7\u5374"
    },
    {
      id: "bumblebee",
      name: "\u96C4\u8702",
      short: "\u96C4\u8702",
      color: "#c8742f",
      ability: "\u632F\u52A8\u611F\u77E5",
      abilityType: "passive",
      cooldown: 0,
      radius: 0.44,
      desc: "\u9760\u8FD1\u74F6\u76D6\u65F6\u8EAB\u4F53\u5171\u632F\uFF0C\u5C4F\u5E55\u8FB9\u7F18\u968F\u8DDD\u79BB\u640F\u52A8\u3002",
      detail: "\u88AB\u52A8 \xB7 \u5E38\u9A7B"
    },
    {
      id: "beetle",
      name: "\u91D1\u9F9F\u5B50",
      short: "\u91D1\u9F9F\u5B50",
      color: "#6fa86b",
      ability: "\u6398\u571F\u89C6\u91CE",
      abilityType: "active",
      cooldown: 12,
      radius: 0.46,
      desc: "\u6309 F \u6807\u51FA\u9644\u8FD1\u6240\u6709\u74F6\u76D6\u5237\u65B0\u70B9\uFF0C\u770B\u5F97\u6BD4\u540C\u4F34\u8FDC\u3002",
      detail: "\u4E3B\u52A8 \xB7 12 \u79D2\u51B7\u5374"
    },
    {
      id: "hoverfly",
      name: "\u9ED1\u5E26\u98DF\u869C\u8747",
      short: "\u98DF\u869C\u8747",
      color: "#a8d36b",
      ability: "\u60AC\u505C",
      abilityType: "passive",
      cooldown: 0,
      radius: 0.28,
      desc: "\u91CD\u529B\u66F4\u5C0F\u3001\u6EDE\u7A7A\u66F4\u4E45\uFF0C\u843D\u70B9\u6BD4\u540C\u4F34\u66F4\u4ECE\u5BB9\u3002",
      detail: "\u88AB\u52A8 \xB7 \u5E38\u9A7B"
    }
  ];
  var gravityOf = (roleId) => roleId === "hoverfly" ? RULES.GRAVITY * 0.78 : RULES.GRAVITY;
  var GULLY = { minX: -26.4, maxX: 34.2, minZ: -4.6, maxZ: 4.6, floor: -2.4 };
  var PATH_Y = 0;
  var DECK_TOP = PATH_Y + 0.55;
  var LEDGE_TOP = PATH_Y + 0.42;
  var PLANK_TOP = PATH_Y + 0.55;
  var DECK = { w: 8.3, d: 6 };
  var LAYER_X = [-20, -8.8, 2.4, 13.6, 24.8];
  var SPAWN = { x: -40, z: 0 };
  var MEADOW = { minX: -60, maxX: -12, minZ: -14, maxZ: 32 };
  var STATION = { x: -36, z: 12 };
  var CONSOLE = { x: 38.85, z: 0 };
  var CONSOLE_TRIGGER = { x: 38.85, z: 0, r: 2.6 };
  var CAP_POINTS = [
    { x: -50, z: 9, restricted: false },
    { x: -44, z: 27, restricted: false },
    { x: -33, z: 19, restricted: false },
    { x: -29, z: 9, restricted: false },
    { x: -21, z: 25, restricted: false },
    { x: -55, z: -8, restricted: false },
    { x: -30, z: -11, restricted: false },
    { x: -13, z: 30, restricted: true }
    // 蚜虫石缝内
  ];
  var HAZARD = {
    minX: GULLY.minX,
    maxX: GULLY.maxX,
    minZ: GULLY.minZ,
    maxZ: GULLY.maxZ,
    maxY: -0.6
  };
  var LAYERS = LAYER_X.map((x, i) => {
    const dHalf = DECK.w / 2;
    return {
      index: i + 1,
      x,
      deck: { minX: x - 2.6, maxX: x + 2.6, minZ: -2.6, maxZ: 2.6 },
      ledges: [],
      // 2026-11-25：两枚瓶盖向起跳台收拢（中心距原来 5.7m → 5.0m，左右净空 3.6m → 1.6m）。
      // 跳跃冲量 8.6m/s × 0.64s ≈ 5.5m，仍能稳稳落到盖心；测试全由 LAYERS 派生，无需改断言。
      pads: {
        left: { minX: x + 3.3, maxX: x + 6.7, minZ: -3.4, maxZ: -0.2 },
        right: { minX: x + 3.3, maxX: x + 6.7, minZ: 0.2, maxZ: 3.4 }
      }
    };
  });
  var FINAL_PLATFORM = { minX: 34.7, maxX: 43, minZ: -3.4, maxZ: 3.4, top: 0.08 };
  var WIN_CAP = { x: FINAL_PLATFORM.minX + 1.55, z: 0, r: 2.06, top: FINAL_PLATFORM.top + 0.5 };
  var TUNNEL_WALLS = [
    { minX: -18, maxX: -12, minZ: 28.4, maxZ: 29.65 },
    { minX: -18, maxX: -12, minZ: 30.35, maxZ: 31.6 },
    { minX: -12.4, maxX: -11.7, minZ: 28.4, maxZ: 31.6 }
  ];
  function inGully(x, z) {
    return x >= GULLY.minX && x <= GULLY.maxX && z >= GULLY.minZ && z <= GULLY.maxZ;
  }
  function surfaceHeightAt(x, z, removedPads2 = null) {
    let best = null;
    const consider = (h) => {
      if (h !== null && (best === null || h > best)) best = h;
    };
    if (inGully(x, z)) {
      consider(GULLY.floor);
    } else if (x >= MEADOW.minX && x <= MEADOW.maxX && z >= MEADOW.minZ && z <= MEADOW.maxZ) {
      consider(0);
    }
    if (x >= SPAWN.x - 9 && x <= SPAWN.x + 9 && z >= SPAWN.z - 5 && z <= SPAWN.z + 5) consider(0.08);
    for (const L of LAYERS) {
      if (x >= L.deck.minX && x <= L.deck.maxX && z >= L.deck.minZ && z <= L.deck.maxZ) consider(DECK_TOP);
      for (const p of L.ledges) {
        if (x >= p.minX && x <= p.maxX && z >= p.z - p.w / 2 && z <= p.z + p.w / 2) consider(LEDGE_TOP);
      }
      for (const side of ["left", "right"]) {
        if (removedPads2 && removedPads2.has(`${L.index}-${side}`)) continue;
        const pd = L.pads[side];
        if (x >= pd.minX && x <= pd.maxX && z >= pd.minZ && z <= pd.maxZ) consider(PLANK_TOP);
      }
    }
    const F = FINAL_PLATFORM;
    if (x >= F.minX && x <= F.maxX && z >= F.minZ && z <= F.maxZ) consider(F.top);
    if (Math.hypot(x - WIN_CAP.x, z - WIN_CAP.z) <= WIN_CAP.r) consider(WIN_CAP.top);
    return best;
  }
  function padAt(layerIndex, x, z, margin = 0.12) {
    const L = LAYERS[layerIndex - 1];
    if (!L) return null;
    for (const side of ["left", "right"]) {
      const p = L.pads[side];
      if (x >= p.minX - margin && x <= p.maxX + margin && z >= p.minZ - margin && z <= p.maxZ + margin) return side;
    }
    return null;
  }
  function collideWalls(x, z, radius) {
    let px2 = x, pz2 = z;
    for (const w of TUNNEL_WALLS) {
      const cx = Math.max(w.minX, Math.min(px2, w.maxX));
      const cz = Math.max(w.minZ, Math.min(pz2, w.maxZ));
      const dx = px2 - cx, dz = pz2 - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < radius * radius) {
        const d = Math.sqrt(d2) || 1e-4;
        if (d2 < 1e-8) {
          const left = px2 - w.minX, right = w.maxX - px2, near = pz2 - w.minZ, far = w.maxZ - pz2;
          const m = Math.min(left, right, near, far);
          if (m === left) px2 = w.minX - radius;
          else if (m === right) px2 = w.maxX + radius;
          else if (m === near) pz2 = w.minZ - radius;
          else pz2 = w.maxZ + radius;
        } else {
          px2 = cx + dx / d * radius;
          pz2 = cz + dz / d * radius;
        }
      }
    }
    return { x: px2, z: pz2 };
  }
  function clampWorld(x, z) {
    return {
      x: Math.max(MEADOW.minX + 0.5, Math.min(FINAL_PLATFORM.maxX, x)),
      z: Math.max(MEADOW.minZ + 0.5, Math.min(MEADOW.maxZ - 0.5, z))
    };
  }
  function isLethal(x, y, z) {
    if (y < RULES.KILL_Y) return true;
    return y < HAZARD.maxY && x > HAZARD.minX && x < HAZARD.maxX && z > HAZARD.minZ && z < HAZARD.maxZ;
  }


  var CAP_LAYOUT = [
    ["capCherryCoke", "capSprite"],
    // 1 红可乐 | 柠檬绿
    ["capCreamSoda", "capGrape"],
    // 2 奶油黄 | 葡萄紫
    ["capJackOrange", "capCherry"],
    // 3 霜橙   | 樱桃红
    ["capDragon", "capBurgundy"],
    // 4 龙奶油 | 勃艮第
    ["capCherrySmash", "capOrange"]
    // 5 樱桃砸 | 橙
  ];
  var CAP_CENTER = ["capColaBear", "capCreamSoda", "capSprite", "capCherryCoke", "capGrape"];
  var capSaturation = (layer) => 0.3 + (layer - 1) * 0.175;

  // server/game.js
  var D = (ms, scale) => ms * scale;
  var Room = class {
    constructor(io, opts = {}) {
      this.io = io;
      this.channel = opts.channel || "room";
      this.scale = opts.timeScale || 1;
      this.players = /* @__PURE__ */ new Map();
      this.order = [];
      this.phase = "lobby";
      this.layer = this.freshLayer(1);
      this.caps = [];
      this.station = { stored: 0 };
      this.draw = null;
      this.pick = null;
      this.bullet = null;
      this.stats = { falls: 0, revives: 0, capsUsed: 0, eliminated: 0, cleared: 0 };
      this.consoleUnlocked = false;
      this.consoleClosed = false;
      this.lastTick = Date.now();
      this.recentEvents = [];
      this.dangerSides = {};
      this.initCaps();
      this.rollDangerSides();
      this.loop = setInterval(() => this.tick(), 1e3 / RULES.TICK_HZ);
    }
    // ------------------------------------------------------------ 基础
    now() {
      return Date.now();
    }
    d(ms) {
      return D(ms, this.scale);
    }
    stop() {
      clearInterval(this.loop);
    }
    freshLayer(index) {
      return {
        index,
        // waiting → countdown（站在起跳台，等 A/D 起飞）
        //        → selecting（已落在某一枚瓶盖上，等 A/D 落定）
        //        → locked/bullet（已锁定，危险瓶盖开始下沉）→ dropping → clear
        phase: "waiting",
        // waiting | countdown | selecting | locked | bullet | dropping | dead_wait | clear
        countdownEndsAt: 0,
        choiceLaunchedAt: 0,
        lockedSide: null,
        dangerSide: null,
        // 本层唯一的危险瓶盖，由开局统一抽取，绝不重随
        landedSide: null,
        // 挑战者当前站定的那一枚（selecting 阶段）
        timedOut: false,
        // 只是提示"该选了"，不再自动判死
        targetSide: null,
        dropped: { left: false, right: false },
        deckCollapsed: false,
        dropAt: 0,
        startedAt: 0
      };
    }
    /** 开局统一抽取每层唯一的危险瓶盖。只在 start() 调用：
        死亡复活、超时、重试都不会重随，四名玩家看到的是同一个答案。 */
    rollDangerSides() {
      this.dangerSides = {};
      for (let i = 1; i <= RULES.LAYER_COUNT; i++) {
        this.dangerSides[i] = Math.random() < 0.5 ? "left" : "right";
      }
    }
    alivePlayers() {
      return this.order.map((id) => this.players.get(id)).filter((p) => p && p.alive);
    }
    deadRevivable() {
      return this.order.map((id) => this.players.get(id)).filter((p) => p && !p.alive && !p.eliminated).sort((a, b) => a.reviveEndsAt - b.reviveEndsAt);
    }
    challenger() {
      return this.order.map((id) => this.players.get(id)).find((p) => p && p.isChallenger && p.alive) || null;
    }
    host() {
      return this.players.get(this.order[0]) || null;
    }
    removedPads() {
      const s = /* @__PURE__ */ new Set();
      const L = this.layer;
      if (L.dropped.left) s.add(`${L.index}-left`);
      if (L.dropped.right) s.add(`${L.index}-right`);
      return s;
    }
    // ------------------------------------------------------------ 玩家进出
    addPlayer(socket, name) {
      if (this.order.length >= RULES.PLAYER_COUNT) return null;
      const occupied = new Set([...this.players.values()].map((player) => player.index));
      const index = ROLES.findIndex((_, slot) => !occupied.has(slot));
      const taken = new Set([...this.players.values()].map((player) => player.roleId));
      const role = ROLES.find((r) => !taken.has(r.id)) || ROLES[0];
      const p = {
        id: socket.id,
        index,
        name: name || `\u73A9\u5BB6${index + 1}`,
        roleId: role.id,
        roleName: role.name,
        radius: role.radius,
        ready: false,
        x: -46 + index * 3.4,
        y: 0.08,
        z: 0.6,
        vy: 0,
        grounded: true,
        mx: 0,
        mz: 0,
        alive: true,
        eliminated: false,
        isChallenger: false,
        carrying: false,
        carryCount: 0,
        rooted: false,
        frozen: false,
        hold: null,
        abilityReadyAt: 0,
        reviveEndsAt: 0,
        connected: true
      };
      this.players.set(p.id, p);
      this.order.push(p.id);
      socket.join(this.channel);
      this.broadcastEvent({ type: "join", player: { index, name: p.name, roleId: p.roleId } });
      return p;
    }
    // ------------------------------------------------------------ 角色选择 / 准备
    /** 该角色当前被谁占用（未占用返回 null） */
    roleOwner(roleId, exceptId = null) {
      for (const p of this.players.values()) {
        if (p.id !== exceptId && p.roleId === roleId) return p;
      }
      return null;
    }
    /** 选角：只能在自己未准备时改；被别人占用的角色不能抢。 */
    selectRole(byId, roleId) {
      const p = this.players.get(byId);
      if (!p) return { ok: false, reason: "no_player" };
      if (this.phase === "playing") return { ok: false, reason: "already", message: "\u672C\u5C40\u5DF2\u5F00\u59CB\uFF0C\u65E0\u6CD5\u66F4\u6362\u89D2\u8272" };
      if (!ROLES.some((r) => r.id === roleId)) return { ok: false, reason: "bad_role" };
      if (p.roleId === roleId) return { ok: true, roleId };
      const owner = this.roleOwner(roleId, p.id);
      if (owner) return { ok: false, reason: "taken", message: `${ROLES.find((r) => r.id === roleId).name} \u5DF2\u88AB ${owner.name} \u9009\u4E2D` };
      const prev = p.roleId;
      p.roleId = roleId;
      p.roleName = ROLES.find((r) => r.id === roleId).name;
      p.radius = ROLES.find((r) => r.id === roleId).radius;
      this.broadcastEvent({ type: "roleChanged", playerId: p.id, roleId, prev });
      return { ok: true, roleId };
    }
    /** 准备 / 取消准备。角色一旦确认准备就锁住，避免开局瞬间换人。 */
    setReady(byId, value) {
      const p = this.players.get(byId);
      if (!p) return { ok: false, reason: "no_player" };
      if (this.phase === "playing") return { ok: false, reason: "already" };
      p.ready = !!value;
      this.broadcastEvent({ type: "readyChanged", playerId: p.id, ready: p.ready });
      return { ok: true, ready: p.ready };
    }
    /** 是否所有在场玩家都已准备（且人数已满） */
    allReady() {
      if (this.order.length < RULES.PLAYER_COUNT) return false;
      return this.order.every((id) => this.players.get(id)?.ready);
    }
    removePlayer(id) {
      const p = this.players.get(id);
      if (!p) return;
      this.releaseCap(p);
      this.players.delete(id);
      this.order = this.order.filter((x) => x !== id);
      if (this.order.length === 0) {
        this.resetToLobby();
      } else if (this.phase === "playing" && !this.alivePlayers().length) {
        this.gameOver();
      } else if (this.phase === "playing" && !this.consoleUnlocked && p.isChallenger) {
        this.autoAssignChallenger();
      }
    }
    resetToLobby() {
      this.phase = "lobby";
      this.layer = this.freshLayer(1);
      this.caps = [];
      this.initCaps();
      this.station = { stored: 0 };
      this.consoleUnlocked = false;
      this.consoleClosed = false;
      this.draw = null;
      this.pick = null;
      this.bullet = null;
      for (const p of this.players.values()) p.ready = false;
    }
    // ------------------------------------------------------------ 开局 / 重开
    start(byId, opts = {}) {
      if (this.phase === "playing") return { ok: false, reason: "already" };
      if (this.order.length === 0) return { ok: false, reason: "empty" };
      const host = this.host();
      if (host && byId && byId !== host.id) return { ok: false, reason: "not_host" };
      if (!opts.solo && !this.allowSolo) {
        if (this.order.length < RULES.PLAYER_COUNT) {
          return { ok: false, reason: "need_4", message: "\u9700\u8981\u56DB\u540D\u82F1\u96C4\u5230\u9F50" };
        }
        if (!this.allReady()) {
          return { ok: false, reason: "not_ready", message: "\u8FD8\u6709\u540C\u4F34\u6CA1\u6709\u51C6\u5907" };
        }
      }
      this.phase = "playing";
      this.stats = { falls: 0, revives: 0, capsUsed: 0, eliminated: 0, cleared: 0 };
      this.consoleUnlocked = false;
      this.consoleClosed = false;
      this.layer = this.freshLayer(1);
      this.station = { stored: 0 };
      this.caps = [];
      this.initCaps();
      this.rollDangerSides();
      const spawnY = 0.08;
      this.order.forEach((id, i) => {
        const p = this.players.get(id);
        p.x = -48 + i * 2.2;
        p.y = spawnY;
        p.z = 0.6;
        p.vy = 0;
        p.alive = true;
        p.eliminated = false;
        p.isChallenger = false;
        p.carrying = false;
        p.carryCount = RULES.START_CAPS;
        p.rooted = false;
        p.frozen = false;
        p.hold = null;
        p.reviveEndsAt = 0;
        p.bulletUntil = 0;
        p.rescueChoice = null;
        p.ready = false;
      });
      this.autoAssignChallenger();
      this.broadcastEvent({ type: "roundStart" });
      return { ok: true };
    }
    // ------------------------------------------------------------ 房主固定担任挑战者
    /** 2026-11-26：取消"手动指定挑战者"的选人界面。
        规则改为：第一个进房间的人就是房主，每局都由房主上；
        房主倒下 / 淘汰 / 退出时，按加入顺序顺延给下一位还活着的同伴。 */
    autoAssignChallenger() {
      if (this.phase !== "playing") return null;
      this.pick = null;
      const alive = this.alivePlayers().filter((p) => !p.eliminated);
      if (!alive.length) return null;
      const host = this.host();
      const target = host && alive.includes(host) ? host : alive[0];
      this.assignChallenger(target);
      return target;
    }
    /** 兼容旧接口：不再有"等待指定"的阶段，直接换人（仍然只允许房主操作）。 */
    selectChallenger(byId, targetId) {
      if (this.phase !== "playing") return { ok: false, reason: "no_play" };
      const host = this.host();
      if (host && byId && byId !== host.id) return { ok: false, reason: "not_host", message: "\u53EA\u6709\u623F\u4E3B\u80FD\u6362\u6311\u6218\u8005" };
      const target = this.players.get(targetId);
      if (!target || !target.alive || target.eliminated) return { ok: false, reason: "bad_target" };
      this.pick = null;
      this.assignChallenger(target);
      return { ok: true };
    }
    assignChallenger(p) {
      this.order.forEach((id) => {
        const q = this.players.get(id);
        if (q) {
          q.isChallenger = false;
          q.rooted = false;
        }
      });
      p.isChallenger = true;
      this.placeChallengerOnLayer(p);
      this.broadcastEvent({ type: "challenger", playerId: p.id, name: p.name, layer: this.layer.index });
    }
    placeChallengerOnLayer(p) {
      const L = LAYERS[this.layer.index - 1];
      this.layer = { ...this.freshLayer(this.layer.index) };
      p.x = L.x;
      p.z = 0;
      p.y = DECK_TOP;
      p.vy = 0;
      p.grounded = true;
      p.rooted = true;
      p.hold = null;
      p.jumping = false;
      p.jumpUntil = 0;
      p.padLanding = null;
      p.selectedSide = null;
      this.layer.phase = "countdown";
      this.layer.startedAt = this.now();
      this.layer.choiceLaunchedAt = 0;
      const settleMs = this.d(350);
      this.layer.countdownEndsAt = this.layer.startedAt + settleMs + this.d(RULES.CHOICE_SECONDS * 1e3);
      setTimeout(() => {
        const q = this.players.get(p.id);
        if (q && q.rooted) q.rooted = false;
      }, settleMs);
    }
    // ------------------------------------------------------------ 主循环
    tick() {
      const now2 = this.now();
      const dt = Math.min(0.1, (now2 - this.lastTick) / 1e3);
      this.lastTick = now2;
      this.updateMovement(dt, now2);
      this.updateCaps(now2);
      this.updateHolds(now2);
      this.updateLayer(now2);
      this.updateDeaths(now2);
      this.updateBullet(now2);
      this.updateSpectateDeadlines(now2);
      this.maybeSnapshot(now2);
    }
    updateMovement(dt, now2) {
      for (const id of this.order) {
        const p = this.players.get(id);
        if (!p || !p.alive || p.rooted || p.hold) {
          if (p) {
            p.mx = 0;
            p.mz = 0;
          }
          continue;
        }
        const autoPadJump = p.isChallenger && now2 < (p.autoJumpUntil || 0) && !p.grounded;
        const len = autoPadJump ? 0 : Math.hypot(p.mx, p.mz);
        let vx = 0, vz = 0;
        if (len > 0.01) {
          vx += p.mx / Math.max(1, len) * RULES.MOVE_SPEED;
          vz += p.mz / Math.max(1, len) * RULES.MOVE_SPEED;
        }
        if (now2 < (p.jumpUntil || 0)) {
          vx += p.jumpVX || 0;
          vz += p.jumpVZ || 0;
        }
        if (vx !== 0 || vz !== 0) {
          const c = collideWalls(p.x + vx * dt, p.z + vz * dt, p.radius);
          const cl = clampWorld(c.x, c.z);
          p.x = cl.x;
          p.z = cl.z;
        }
        const g = gravityOf(p.roleId);
        p.padLanding = null;
        const removed = this.removedPads();
        const surf = surfaceHeightAt(p.x, p.z, removed);
        const wasGrounded = p.grounded;
        p.grounded = false;
        if (p.vy > 0.05) {
          p.vy -= g * dt;
          p.y += p.vy * dt;
        } else if (surf !== null && p.y <= surf + RULES.LAND_EPS && p.y >= surf - 0.6) {
          p.y = surf;
          p.vy = 0;
          p.grounded = true;
          p.jumpUntil = 0;
        } else {
          p.vy -= g * dt;
          p.y += p.vy * dt;
          if (p.y < -20) p.y = -20;
        }
        if (p.grounded && !wasGrounded) {
          p.landedAt = now2;
          if (p.jumping && Math.abs(p.y - PLANK_TOP) <= RULES.LAND_EPS) {
            p.padLanding = padAt(this.layer.index, p.x, p.z, 0);
          }
          p.jumping = false;
        }
      }
    }
    updateLayer(now2) {
      if (this.phase !== "playing" || this.pick || this.bullet) return;
      const L = this.layer;
      const ch = this.challenger();
      if (L.phase === "countdown" && ch) {
        if (ch.padLanding && ch.grounded) this.onPadLanded(ch.padLanding);
        else if (!L.timedOut && !L.choiceLaunchedAt && now2 >= L.countdownEndsAt) {
          L.timedOut = true;
          this.broadcastEvent({ type: "choiceTimeout", layer: L.index });
        }
      } else if (L.phase === "selecting" && ch) {
        if (!L.landedSide && ch.padLanding && ch.grounded) this.onPadLanded(ch.padLanding);
        else if (L.landedSide && ch.grounded && this.standingPad(ch) !== L.landedSide) L.landedSide = null;
      } else if (L.phase === "dropping" && L.dropAt && now2 >= L.dropAt + this.d(RULES.TABLE_FALL_MS) + 120) {
      }
    }
    /** 挑战者脚下当前是哪一枚瓶盖（不在瓶盖上返回 null） */
    standingPad(p) {
      if (!p || !p.grounded) return null;
      return padAt(this.layer.index, p.x, p.z, 0);
    }
    /** 挑战者踩稳一枚瓶盖 —— 这一脚就是最终选择，立刻结算。
        2026-11-26 规则改动：不再"落地登记 + 等第二次 A/D 落定"。
        旧逻辑里玩家落上去之后两枚瓶盖都纹丝不动，看着像卡住了；
        现在必须做到"每一层一枚掉、一枚不掉"，落地的瞬间就给出答案。 */
    onPadLanded(side) {
      const L = this.layer;
      const ch = this.challenger();
      if (!ch || L.phase !== "countdown" && L.phase !== "selecting") return;
      if (side !== "left" && side !== "right") return;
      L.phase = "selecting";
      L.landedSide = side;
      L.choiceLaunchedAt = 0;
      ch.selectedSide = side;
      ch.padLanding = null;
      ch.jumping = false;
      ch.rooted = false;
      ch.hold = null;
      this.broadcastEvent({ type: "padLanded", layer: L.index, side });
      this.lockChoice(side);
    }
    /** 从一枚瓶盖跳到另一枚（selecting 阶段按了反方向） */
    hopTo(p, side) {
      const L = this.layer;
      const pad = LAYERS[L.index - 1]?.pads[side];
      if (!pad) return false;
      const tx = (pad.minX + pad.maxX) / 2;
      const tz = (pad.minZ + pad.maxZ) / 2;
      L.landedSide = null;
      p.selectedSide = side;
      p.rooted = false;
      this.launchTo(p, tx, tz);
      this.broadcastEvent({ type: "jump", playerId: p.id, name: p.name, hop: true });
      return true;
    }
    /** 落定：把选择钉死并开始沉降。只有这里会出现瓶盖掉落。 */
    lockChoice(side) {
      const L = this.layer;
      const ch = this.challenger();
      if (!ch || L.phase !== "selecting") return;
      const danger = this.dangerSides[L.index] || "left";
      L.lockedSide = side;
      L.dangerSide = danger;
      L.dropped[danger] = true;
      L.dropAt = this.now();
      ch.padLanding = null;
      this.broadcastEvent({ type: "choiceLocked", side, layer: L.index });
      if (side === danger) {
        L.phase = "bullet";
        ch.rooted = true;
        ch.hold = null;
        this.bullet = {
          playerId: ch.id,
          layer: L.index,
          side,
          endsAt: this.now() + this.d(RULES.BULLET_MS),
          choice: null
        };
        this.broadcastEvent({
          type: "bulletTime",
          playerId: ch.id,
          layer: L.index,
          side,
          ms: this.d(RULES.BULLET_MS)
        });
        return;
      }
      L.phase = "dropping";
      ch.rooted = false;
      this.broadcastEvent({ type: "padDrop", layer: L.index, left: L.dropped.left, right: L.dropped.right, deckCollapsed: false });
      this.broadcastEvent({ type: "choiceResolved", side, layer: L.index, dangerSide: danger, correct: true });
      setTimeout(() => this.advanceLayer(ch), this.d(RULES.TABLE_FALL_MS + 180));
    }
    /** 通过本层：第五层解锁控制台，其余层把挑战者送到下一层的起跳台 */
    advanceLayer(ch) {
      const L = this.layer;
      if (!ch || !ch.alive || this.phase !== "playing" || this.layer.index !== L.index) return;
      if (L.index >= RULES.LAYER_COUNT) {
        this.consoleUnlocked = true;
        L.phase = "clear";
        this.stats.cleared = L.index;
        this.broadcastEvent({ type: "consoleUnlocked" });
        ch.x = WIN_CAP.x;
        ch.z = WIN_CAP.z;
        ch.y = WIN_CAP.top;
        ch.vy = 0;
        ch.grounded = true;
        ch.rooted = false;
        ch.hold = null;
        ch.jumping = false;
        ch.padLanding = null;
        ch.selectedSide = null;
        setTimeout(() => {
          const q = this.players.get(ch.id);
          if (q && q.alive) q.rooted = false;
        }, this.d(200));
        this.broadcastEvent({ type: "layerReady", layer: L.index });
        return;
      }
      L.phase = "clear";
      this.stats.cleared = L.index;
      const next = LAYERS[L.index];
      const nextLayer = this.freshLayer(next.index);
      nextLayer.phase = "countdown";
      nextLayer.startedAt = this.now();
      nextLayer.countdownEndsAt = this.now() + this.d(RULES.CHOICE_SECONDS * 1e3);
      this.layer = nextLayer;
      ch.x = next.x;
      ch.z = 0;
      ch.y = DECK_TOP;
      ch.vy = 0;
      ch.grounded = true;
      ch.rooted = true;
      ch.jumping = false;
      ch.padLanding = null;
      ch.hold = null;
      ch.selectedSide = null;
      setTimeout(() => {
        const q = this.players.get(ch.id);
        if (q && q.alive && this.layer.index === nextLayer.index) q.rooted = false;
      }, this.d(250));
      this.broadcastEvent({ type: "layerReady", layer: nextLayer.index });
    }
    /** 旧版的"超时即双盖塌落"已废弃：未做出选择时瓶盖必须保持稳定。
        现在只广播一次提示，让挑战者继续留在场上思考；不再自行判定。 */
    timeoutLayer() {
      if (this.layer.timedOut) return;
      this.layer.timedOut = true;
      this.broadcastEvent({ type: "choiceTimeout", layer: this.layer.index });
    }
    /** 子弹时间内挑战者选择是否接受救援 */
    chooseRescue(byId, accept) {
      if (!this.bullet || this.bullet.playerId !== byId || this.bullet.choice !== null) return false;
      this.bullet.choice = accept ? "accept" : "decline";
      this.broadcastEvent({ type: "rescueChoice", playerId: byId, accept: !!accept });
      this.resolveBullet();
      return true;
    }
    /** 子弹时间推进：做出选择或倒计时结束后统一结算 */
    updateBullet(now2) {
      const b = this.bullet;
      if (!b) return;
      if (b.choice === null && now2 < b.endsAt) return;
      if (b.choice === null) b.choice = "decline";
      this.resolveBullet();
    }
    /** 结算子弹时间：接受 → 保留救援倒计时；放弃 → 播放完整坠落后死亡结算 */
    resolveBullet() {
      const b = this.bullet;
      if (!b) return;
      this.bullet = null;
      const ch = this.players.get(b.playerId);
      const L = this.layer;
      if (!ch || !ch.alive) return;
      const accept = b.choice === "accept";
      if (accept) {
        L.phase = "dead_wait";
        ch.rooted = false;
        this.beginFall(ch, b.side, true);
        return;
      }
      L.phase = "dead_wait";
      ch.eliminated = true;
      ch.isChallenger = false;
      ch.rooted = false;
      this.beginFall(ch, b.side, false);
    }
    /** 让挑战者带着瓶盖一起坠落，动画播完再执行后续 */
    beginFall(ch, side, revivable) {
      const L = this.layer;
      if (side === null) {
        L.dropped.left = true;
        L.dropped.right = true;
      } else {
        L.dropped[side] = true;
      }
      L.dropAt = this.now();
      this.broadcastEvent({ type: "padDrop", layer: L.index, left: L.dropped.left, right: L.dropped.right, deckCollapsed: L.deckCollapsed });
      this.broadcastEvent({ type: "fallStart", playerId: ch.id, revivable, ms: this.d(RULES.FALL_PLAY_MS) });
      setTimeout(() => {
        if (!ch.alive || this.phase !== "playing") return;
        this.killPlayer(ch, { revivable });
      }, this.d(RULES.FALL_PLAY_MS));
    }
    resolveDrop() {
      const L = this.layer;
      const danger = this.dangerSides[L.index] || "left";
      L.phase = "dropping";
      L.dropped.left = danger === "left";
      L.dropped.right = danger === "right";
      L.dropAt = this.now();
      const ch = this.challenger();
      if (ch) ch.rooted = false;
      this.broadcastEvent({ type: "padDrop", layer: L.index, left: L.dropped.left, right: L.dropped.right, deckCollapsed: L.deckCollapsed });
    }
    completeLayer() {
      const L = this.layer;
      if (L.phase === "clear") return;
      L.phase = "clear";
      this.stats.cleared = L.index;
      this.broadcastEvent({ type: "layerClear", layer: L.index });
      if (L.index >= RULES.LAYER_COUNT) {
        this.consoleUnlocked = true;
        this.broadcastEvent({ type: "consoleUnlocked" });
        return;
      }
      const next = L.index + 1;
      this.layer = this.freshLayer(next);
      const ch = this.challenger();
      if (ch) {
        const nextDeck = LAYERS[next - 1];
        setTimeout(() => {
          const q = this.players.get(ch.id);
          if (!q || !q.alive || this.phase !== "playing") return;
          q.x = nextDeck.x;
          q.z = 0;
          q.y = DECK_TOP;
          q.vy = 0;
          q.grounded = true;
          q.rooted = true;
          q.jumping = false;
          q.padLanding = null;
          q.hold = null;
          this.layer.phase = "countdown";
          this.layer.startedAt = this.now();
          this.layer.countdownEndsAt = this.now() + this.d(RULES.CHOICE_SECONDS * 1e3);
          setTimeout(() => {
            const again = this.players.get(q.id);
            if (again) again.rooted = false;
          }, this.d(250));
          this.broadcastEvent({ type: "layerReady", layer: next });
        }, 450);
      }
    }
    updateDeaths(now2) {
      if (this.phase !== "playing") return;
      for (const id of this.order) {
        const p = this.players.get(id);
        if (!p || !p.alive) continue;
        if (isLethal(p.x, p.y, p.z)) this.killPlayer(p);
      }
    }
    killPlayer(p, opts = {}) {
      if (!p.alive) return;
      const revivable = opts.revivable !== false;
      p.alive = false;
      p.y = 0;
      p.vy = 0;
      p.rooted = false;
      p.hold = null;
      p.carrying = false;
      p.carryCount = 0;
      if (!revivable) p.eliminated = true;
      p.reviveEndsAt = this.now() + this.d(RULES.REVIVE_SECONDS * 1e3);
      this.stats.falls++;
      if (!revivable) this.stats.eliminated++;
      if (p.isChallenger) {
        const L = this.layer;
        if (L.phase === "countdown" || L.phase === "selecting" || L.phase === "locked" || L.phase === "dropping" || L.phase === "bullet") {
          L.phase = "dead_wait";
          L.countdownEndsAt = 0;
        }
      }
      this.broadcastEvent({ type: "death", playerId: p.id, name: p.name, revivable, reviveMs: this.d(RULES.REVIVE_SECONDS * 1e3) });
      if (this.alivePlayers().length === 0) {
        setTimeout(() => {
          if (this.phase === "playing") this.gameOver();
        }, 400);
      }
    }
    updateSpectateDeadlines(now2) {
      if (this.phase !== "playing") return;
      for (const id of this.order) {
        const p = this.players.get(id);
        if (!p || p.alive || p.eliminated) continue;
        if (now2 >= p.reviveEndsAt) {
          p.eliminated = true;
          p.isChallenger = false;
          this.stats.eliminated++;
          this.broadcastEvent({ type: "eliminated", playerId: p.id, name: p.name });
          const alive = this.alivePlayers();
          if (alive.length === 0) {
            this.gameOver();
            return;
          }
          if (alive.length === 1) {
            if (!alive[0].isChallenger) this.assignChallenger(alive[0]);
          } else if (!this.challenger()) {
            this.autoAssignChallenger();
          }
        }
      }
    }
    revivePlayer(target) {
      target.alive = true;
      target.eliminated = false;
      target.reviveEndsAt = 0;
      target.hold = null;
      target.rooted = false;
      target.carryCount = 0;
      this.stats.revives++;
      this.stats.capsUsed += RULES.REVIVE_COST;
      this.broadcastEvent({ type: "revive", playerId: target.id, name: target.name });
      this.order.forEach((id) => {
        const q = this.players.get(id);
        if (q) q.isChallenger = false;
      });
      target.isChallenger = true;
      this.placeChallengerOnLayer(target);
      this.broadcastEvent({ type: "challenger", playerId: target.id, name: target.name, layer: this.layer.index });
    }
    gameOver() {
      this.phase = "gameover";
      this.order.forEach((id) => {
        const p = this.players.get(id);
        if (p) {
          p.hold = null;
          p.rooted = true;
        }
      });
      this.broadcastEvent({ type: "gameover", stats: this.gameSummary() });
    }
    victory() {
      this.phase = "victory";
      this.consoleClosed = true;
      this.stats.capsUsed = this.stats.capsUsed;
      this.broadcastEvent({ type: "victory", stats: this.gameSummary() });
    }
    gameSummary() {
      return {
        progress: this.consoleUnlocked ? RULES.LAYER_COUNT : this.stats.cleared,
        totalLayers: RULES.LAYER_COUNT,
        falls: this.stats.falls,
        revives: this.stats.revives,
        eliminated: this.stats.eliminated,
        capsUsed: this.stats.capsUsed,
        stored: this.station.stored
      };
    }
    // ------------------------------------------------------------ 瓶盖
    initCaps() {
      const pool = [...CAP_POINTS.keys()].filter((i) => !CAP_POINTS[i].restricted);
      const used = /* @__PURE__ */ new Set();
      this.caps = [];
      for (let i = 0; i < RULES.CAPS_ON_MAP; i++) {
        let idx;
        let guard = 0;
        do {
          idx = pool[Math.floor(Math.random() * pool.length)];
          guard++;
        } while (used.has(idx) && guard < 30);
        used.add(idx);
        this.caps.push({ id: i, pointIndex: idx, state: "active", claimedBy: null, availableAt: 0 });
      }
    }
    respawnCap(cap) {
      const activePoints = new Set(this.caps.filter((c) => c !== cap && c.state === "active").map((c) => c.pointIndex));
      const pool = [...CAP_POINTS.keys()].filter((i) => !activePoints.has(i));
      const restrictedUsed = this.caps.some((c) => c !== cap && CAP_POINTS[c.pointIndex]?.restricted);
      const free = pool.filter((i) => !(CAP_POINTS[i].restricted && restrictedUsed));
      const list = free.length ? free : pool;
      cap.pointIndex = list[Math.floor(Math.random() * list.length)];
      cap.state = "active";
      cap.claimedBy = null;
      cap.availableAt = 0;
      this.broadcastEvent({ type: "capSpawn", capId: cap.id, pointIndex: cap.pointIndex });
    }
    updateCaps(now2) {
      if (this.phase !== "playing") return;
      const stopRefresh = this.alivePlayers().length <= 1;
      for (const cap of this.caps) {
        if (cap.state === "taken" && now2 >= cap.availableAt && !stopRefresh) this.respawnCap(cap);
      }
    }
    // ------------------------------------------------------------ 交互长按
    handleHold(p, kind, id, down) {
      const now2 = this.now();
      if (!down) {
        if (p.hold && (!kind || p.hold.kind === kind)) p.hold = null;
        return;
      }
      if (!p.alive || p.eliminated) return;
      if (kind === "cap") {
        const cap = this.caps.find((c) => c.id === id);
        if (!cap || cap.state !== "active") return;
        if ((p.carryCount || 0) >= RULES.CARRY_LIMIT) return;
        if (cap.claimedBy && cap.claimedBy !== p.id) return;
        if (!this.inCapRange(p, cap)) return;
        cap.claimedBy = p.id;
        p.hold = { kind, id, startedAt: now2, duration: this.d(RULES.PICKUP_HOLD_MS) };
      } else if (kind === "store") {
        if ((p.carryCount || 0) <= 0 || this.station.stored >= RULES.STATION_CAPACITY) return;
        if (!this.inStationRange(p)) return;
        p.hold = { kind, id: null, startedAt: now2, duration: this.d(RULES.STORE_HOLD_MS) };
      } else if (kind === "revive") {
        if (this.station.stored < RULES.REVIVE_COST || this.deadRevivable().length === 0) return;
        if (!this.inStationRange(p)) return;
        p.hold = { kind, id: null, startedAt: now2, duration: this.d(RULES.REVIVE_HOLD_MS) };
      } else if (kind === "console") {
        if (!this.consoleUnlocked || this.phase !== "playing") return;
        if (!this.inConsoleRange(p)) return;
        p.hold = { kind, id: null, startedAt: now2, duration: this.d(RULES.CONSOLE_HOLD_MS) };
      }
    }
    inCapRange(p, cap) {
      const pt = CAP_POINTS[cap.pointIndex];
      return Math.hypot(p.x - pt.x, p.z - pt.z) < 1.7 && Math.abs(p.y) < 2;
    }
    inStationRange(p) {
      return Math.hypot(p.x - STATION.x, p.z - STATION.z) < 2.6 && Math.abs(p.y) < 2;
    }
    inConsoleRange(p) {
      return Math.hypot(p.x - CONSOLE_TRIGGER.x, p.z - CONSOLE_TRIGGER.z) < CONSOLE_TRIGGER.r;
    }
    updateHolds(now2) {
      for (const id of this.order) {
        const p = this.players.get(id);
        if (!p || !p.hold) continue;
        if (Math.hypot(p.mx, p.mz) > 0.05) {
          if (p.hold.kind === "cap") this.releaseCap(p);
          p.hold = null;
          continue;
        }
        const h = p.hold;
        let stillValid = true;
        if (h.kind === "cap") {
          const cap = this.caps.find((c) => c.id === h.id);
          stillValid = cap && cap.state === "active" && this.inCapRange(p, cap);
        }
        if (h.kind === "store" || h.kind === "revive") stillValid = this.inStationRange(p);
        if (h.kind === "console") stillValid = this.inConsoleRange(p) && this.phase === "playing";
        if (!stillValid) {
          if (h.kind === "cap") this.releaseCap(p);
          p.hold = null;
          continue;
        }
        if (now2 - h.startedAt >= h.duration) this.completeHold(p, h);
      }
    }
    releaseCap(p) {
      const cap = this.caps.find((c) => c.claimedBy === p.id);
      if (cap) cap.claimedBy = null;
    }
    completeHold(p, h) {
      p.hold = null;
      if (h.kind === "cap") {
        const cap = this.caps.find((c) => c.id === h.id);
        if (!cap || cap.state !== "active") return;
        cap.state = "taken";
        cap.claimedBy = null;
        cap.availableAt = this.now() + this.d(RULES.CAP_RESPAWN_SECONDS * 1e3);
        p.carryCount = (p.carryCount || 0) + 1;
        p.carrying = p.carryCount > 0;
        this.broadcastEvent({ type: "capPickup", playerId: p.id, name: p.name, capId: cap.id, pointIndex: cap.pointIndex, carryCount: p.carryCount });
      } else if (h.kind === "store") {
        if ((p.carryCount || 0) <= 0 || this.station.stored >= RULES.STATION_CAPACITY) return;
        p.carryCount--;
        p.carrying = p.carryCount > 0;
        this.station.stored++;
        this.broadcastEvent({ type: "capStore", playerId: p.id, stored: this.station.stored });
      } else if (h.kind === "revive") {
        const dead = this.deadRevivable();
        if (!dead.length || this.station.stored < RULES.REVIVE_COST) return;
        this.station.stored -= RULES.REVIVE_COST;
        this.revivePlayer(dead[0]);
      } else if (h.kind === "console") {
        if (!this.consoleUnlocked) return;
        this.victory();
      }
    }
    // ------------------------------------------------------------ 能力
    useAbility(p) {
      const now2 = this.now();
      if (!p.alive || now2 < p.abilityReadyAt) return null;
      const role = ROLES.find((r) => r.id === p.roleId);
      if (role.abilityType !== "active") return null;
      p.abilityReadyAt = now2 + role.cooldown * 1e3;
      const out = { type: "ability", role: p.roleId, playerId: p.id, cooldown: role.cooldown };
      if (p.roleId === "bee") {
        const active = this.caps.filter((c) => c.state === "active");
        let best = null, bd = 1e9;
        for (const c of active) {
          const pt = CAP_POINTS[c.pointIndex];
          const d = Math.hypot(pt.x - p.x, pt.z - p.z);
          if (d < bd) {
            bd = d;
            best = pt;
          }
        }
        out.target = best ? { x: best.x, z: best.z, dist: bd } : null;
      } else if (p.roleId === "beetle") {
        out.mounds = CAP_POINTS.map((pt, i) => ({ i, x: pt.x, z: pt.z, restricted: pt.restricted })).filter((pt) => Math.hypot(pt.x - p.x, pt.z - p.z) < 20);
      }
      this.broadcastEvent(out);
      return out;
    }
    // ------------------------------------------------------------ 跳跃（服务器权威）
    /**
     * Space 起跳：只有真正站在地面上、未被定身/未长按交互的存活玩家可跳。
     * 起跳只设置速度，位移与重力积分统一交给 updateMovement，杜绝客户端直接改坐标。
     */
    /** 朝一个点精确起跳：按滞空时间反算水平速度，落点就是目标中心。
        旧版用固定 JUMP_FORWARD=8.6 的 0.64s 冲量，无论多远都推 5.5m，
        从起跳台跳向瓶盖必然越过目标掉进沟里（这就是"跳瓶盖总是掉"的根因）。 */
    launchTo(p, tx, tz) {
      const T = 2 * RULES.JUMP_SPEED / RULES.GRAVITY;
      p.vy = RULES.JUMP_SPEED;
      p.grounded = false;
      p.jumping = true;
      p.jumpAt = this.now();
      p.padLanding = null;
      p.jumpVX = (tx - p.x) / T;
      p.jumpVZ = (tz - p.z) / T;
      p.jumpUntil = this.now() + T * 1e3;
      p.autoJumpUntil = p.jumpUntil;
    }
    jump(p, requestedSide = null) {
      if (!p || !p.alive || p.rooted || p.hold || !p.grounded) return false;
      const L = this.layer;
      if (p.isChallenger && this.phase === "playing") {
        if (L.phase === "countdown" && !L.choiceLaunchedAt) {
          if (!requestedSide) return false;
          p.selectedSide = requestedSide;
          L.choiceLaunchedAt = this.now();
          L.countdownEndsAt = this.now() + this.d(2600);
          const pad = LAYERS[L.index - 1]?.pads[requestedSide];
          if (pad) {
            this.launchTo(p, (pad.minX + pad.maxX) / 2, (pad.minZ + pad.maxZ) / 2);
            this.broadcastEvent({ type: "jump", playerId: p.id, name: p.name });
            return true;
          }
        } else if (L.phase === "selecting") {
          return false;
        }
      }
      p.vy = RULES.JUMP_SPEED;
      p.grounded = false;
      p.jumping = true;
      p.jumpAt = this.now();
      const len = Math.hypot(p.mx, p.mz);
      const dx = len > 0.05 ? p.mx / len : 1;
      const dz = len > 0.05 ? p.mz / len : 0;
      p.jumpVX = dx * RULES.JUMP_FORWARD;
      p.jumpVZ = dz * RULES.JUMP_FORWARD;
      p.jumpUntil = this.now() + 260;
      this.broadcastEvent({ type: "jump", playerId: p.id, name: p.name });
      return true;
    }
    // ------------------------------------------------------------ 输入 / 快照
    setInput(p, mx, mz) {
      if (!p || !p.alive) {
        if (p) {
          p.mx = 0;
          p.mz = 0;
        }
        return;
      }
      const l = Math.hypot(mx, mz);
      if (l > 1) {
        mx /= l;
        mz /= l;
      }
      p.mx = mx;
      p.mz = mz;
    }
    /**
     * A/D 的统一入口。
     * - countdown：只记下方向，真正的位移交给 jump()；
     * - selecting：踩在同一枚瓶盖上 → 落定（锁定）；踩在另一枚上 → 跳过去重选。
     */
    chooseSide(p, side) {
      if (!p || !p.alive || !p.isChallenger || this.phase !== "playing") return false;
      if (side !== "left" && side !== "right") return false;
      const L = this.layer;
      if (L.phase === "countdown") {
        if (L.choiceLaunchedAt) return false;
        p.selectedSide = side;
        return true;
      }
      if (L.phase === "selecting") {
        if (!L.landedSide) return this.hopTo(p, side);
        if (side === L.landedSide) {
          this.lockChoice(side);
          return true;
        }
        return this.hopTo(p, side);
      }
      return false;
    }
    maybeSnapshot(now2) {
      const interval = 1e3 / RULES.SNAPSHOT_HZ;
      if (!this._lastSnap || now2 - this._lastSnap >= interval) {
        const previous = this._lastSnap ?? now2 - interval;
        this._lastSnap = previous + Math.floor((now2 - previous) / interval) * interval;
        this.io.to(this.channel).emit("state", this.serialize(now2));
      }
    }
    serialize(now2) {
      const L = this.layer;
      return {
        now: now2,
        phase: this.phase,
        scale: this.scale,
        layer: {
          index: L.index,
          phase: L.phase,
          countdownEndsAt: L.countdownEndsAt,
          choiceMs: this.d(RULES.CHOICE_SECONDS * 1e3),
          choiceLaunchedAt: L.choiceLaunchedAt,
          lockedSide: L.lockedSide,
          landedSide: L.landedSide,
          timedOut: L.timedOut,
          // 危险瓶盖在锁定前绝不下发，避免改客户端偷看答案
          dangerSide: L.lockedSide ? L.dangerSide : null,
          dropped: L.dropped,
          deckCollapsed: L.deckCollapsed,
          cleared: this.stats.cleared
        },
        consoleUnlocked: this.consoleUnlocked,
        consoleClosed: this.consoleClosed,
        players: this.order.map((id) => this.players.get(id)).filter(Boolean).map((p) => ({
          id: p.id,
          index: p.index,
          name: p.name,
          roleId: p.roleId,
          ready: !!p.ready,
          x: +p.x.toFixed(3),
          y: +p.y.toFixed(3),
          z: +p.z.toFixed(3),
          vy: +(p.vy || 0).toFixed(3),
          grounded: p.grounded,
          alive: p.alive,
          eliminated: p.eliminated,
          isChallenger: p.isChallenger,
          carrying: p.carrying,
          carryCount: p.carryCount || 0,
          rooted: p.rooted,
          hold: p.hold ? { kind: p.hold.kind, elapsed: now2 - p.hold.startedAt, duration: p.hold.duration } : null,
          selectedSide: p.isChallenger ? p.selectedSide || null : null,
          reviveEndsAt: p.alive ? 0 : p.reviveEndsAt,
          abilityReadyAt: p.abilityReadyAt,
          connected: p.connected
        })),
        caps: this.caps.map((c) => ({ id: c.id, pointIndex: c.pointIndex, state: c.state, claimedBy: c.claimedBy, availableAt: c.availableAt })),
        station: { ...this.station, capacity: RULES.STATION_CAPACITY, cost: RULES.REVIVE_COST },
        pick: this.pick ? { reason: this.pick.reason, candidateIds: this.pick.candidateIds } : null,
        bullet: this.bullet ? {
          playerId: this.bullet.playerId,
          layer: this.bullet.layer,
          side: this.bullet.side,
          endsAt: this.bullet.endsAt,
          choice: this.bullet.choice
        } : null,
        stats: this.gameSummary(),
        hostId: this.order[0] || null
      };
    }
    broadcastEvent(evt) {
      this.io.to(this.channel).emit("event", { ...evt, t: this.now() });
    }
  };

module.exports = {
  Room, RULES, ROLES, CAP_POINTS, STATION, CAP_LAYOUT, CAP_CENTER,
  CONSOLE_TRIGGER, LAYERS,
  CAPS_ON_MAP: RULES.CAPS_ON_MAP
};
