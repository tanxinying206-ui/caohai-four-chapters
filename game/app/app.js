/**
 * 草海四章 · 总入口
 * 首页 → 选角 → 玩法介绍 →（联机：房间 → 大厅 → 开局）→ 小地图 → 探索窗口 → 传送同意 → 终局
 * 所有游戏内状态由各图原件的只读适配器提供；联机状态以服务端快照为准。
 */

import {
  $, $$, el, esc, toast, openModal, closeModal, renderScene, heroArt, ambient,
  fmtClock, fmtRelative, saveSession, loadSession, clearSession, savePrefs, loadPrefs, clamp,
  loadProgress, saveProgress, clearProgress
} from './core.js';
import { RoomClient } from './net.js';
import { loadManifest, MapStage } from './maps.js';
import { PadUI } from './pad-ui.js';

/* ------------------------------------------------------------------ 状态 */

const S = {
  manifest: null,
  maps: [],
  final: null,
  mode: null,             // 'solo' | 'coop'
  heroId: null,
  focusIndex: 0,
  view: 'home',
  stage: null,
  stageMap: null,
  touch: null,
  track: { complete: false, safe: false, safeAt: 0, ready: false },
  latch: { runId: null, complete: false, safe: false },
  client: null,
  room: null,             // { code, token, seatId }
  snap: null,
  hudTimer: null,
  bannerShown: false,
  lastPreflightReason: null,
  finalStage: null,        // 终局大地图的 MapStage（只在 committed/final 阶段存在）
  finalPad: null,          // 终局的触屏手柄（大地图 / 跳瓶盖共用一份，切图换配置）
  finalDone: false,
  progress: { v: 1, maps: {}, updatedAt: 0 }   // 单人存档：哪几张图通关了（localStorage）
};

const mapsById = () => Object.fromEntries(S.maps.map((m) => [m.mapId, m]));
const heroById = (id) => S.maps.find((m) => m.heroId === id) || null;
const mySeat = () => (S.snap ? S.snap.seats.find((s) => s.seatId === S.snap.you) : null);

/* ------------------------------------------------------------------ 视图 */

function show(view) {
  S.view = view;
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== view; });
  /* 终局地图很重（130 MB + 一个 102 MB 的挑战页），离开这个视图就整块拆掉 */
  if (view !== 'final') destroyFinalStage();
  updateChrome();
}

function updateChrome() {
  const phase = $('#chrome-phase');
  if (!phase) return;
  if (S.mode === 'coop' && S.snap) {
    phase.textContent = `${S.snap.code} · ${phaseLabel(S.snap.phase)}`;
  } else if (S.mode === 'solo') {
    phase.textContent = 'SOLO · 单人';
  } else {
    phase.textContent = '';
  }
}

function phaseLabel(p) {
  return ({ lobby: '大厅', small_maps: '小地图', consent: '传送确认', preflight: '预检', committed: '已转场', final: '终局', ended: '已结束' })[p] || p;
}

/* ------------------------------------------------------------------ 启动 */

async function boot() {
  renderScene();
  bindGlobal();

  const prefs = loadPrefs();
  S.forceTouch = !!prefs.forceTouch;
  S.progress = loadProgress();

  try {
    S.manifest = await loadManifest();
  } catch (e) {
    document.body.innerHTML = `<div style="padding:40px;font:14px/1.8 system-ui;color:#f3ece0">
      <p>清单读取失败：${esc(e.message)}</p>
      <p>请通过房间服务打开（<code>npm start</code> 后访问 http://localhost:8080），不要直接双击 index.html。</p></div>`;
    return;
  }
  S.maps = S.manifest.maps || [];
  S.final = S.manifest.final || { status: 'pending' };

  /* 直达终局：展陈/验收时不必凑齐四人，也不用走完小地图。
     只读展示，不写房间状态，所以不会影响正在进行的联机局。 */
  if (new URLSearchParams(location.search).get('final') === '1') {
    if (S.final && S.final.status !== 'pending' && S.final.entry) {
      S.mode = 'solo';
      renderFinalView('final');
      show('final');
      return;
    }
    toast('清单里还没有登记终局大地图', 'warn', 5000);
  }

  renderHomeRoster();
  renderLedger();
  updateHomeNote();
  updateSoundBtn();

  const params = new URLSearchParams(location.search);
  const invite = params.get('room');
  if (invite) {
    S.mode = 'coop';
    show('enter');
    $('#inp-code').value = String(invite).toUpperCase();
    toast(`邀请码 ${String(invite).toUpperCase()} 已填入，起个名字就能进`);
  }

  const sess = loadSession();
  if (sess && sess.code && sess.secret) {
    openModal({
      eyebrow: '上次的房间',
      title: `回到 ${sess.code}`,
      body: `<p>检测到上次的席位凭据。刷新、换网络或换页面后可以用它接回同一个席位，已经记录的完成状态不会丢。</p>`,
      actions: [
        { id: 'resume', label: '接回席位', kind: 'primary', onClick: () => resumeRoom(sess) },
        { id: 'forget', label: '忽略', onClick: () => clearSession() }
      ],
      dismissible: true
    });
  }

  // 首次交互后再起公共环境声，避免自动播放策略
  const arm = () => {
    if (ambient.enabled) ambient.start();
    window.removeEventListener('pointerdown', arm);
    window.removeEventListener('keydown', arm);
  };
  window.addEventListener('pointerdown', arm, { once: true });
  window.addEventListener('keydown', arm, { once: true });
}

function renderLedger() {
  const dl = $('#ledger');
  if (!dl) return;
  const sec = (S.manifest.coop && S.manifest.coop.explorationSeconds) || 60;
  const finalPending = !S.final || S.final.status === 'pending';
  const rows = [
    ['小地图', `${S.maps.length} / 4 已校验`, 'ok'],
    ['终局大地图', finalPending ? '0 / 1 待交接' : '1 / 1 已登记', finalPending ? 'pending' : 'ok'],
    ['原件哈希', `${S.maps.length} 项一致`, 'ok'],
    ['探索窗口', `${sec} 秒 / 人`, ''],
    ['席位', '4 人 · 不同英雄', ''],
    ['房间协议', `v${S.manifest.protocolVersion || 3} · SSE`, '']
  ];
  dl.innerHTML = rows.map(([k, v, state]) => `<dt>${esc(k)}</dt><dd ${state ? `data-state="${state}"` : ''}>${esc(v)}</dd>`).join('');
}

function updateHomeNote() {
  const note = $('#home-note');
  if (!note) return;
  if (S.final && S.final.status === 'pending') {
    note.textContent = '终局大地图尚未交接：本版可完成选角、四图并行、个人探索计时与传送同意，转场会停在预检并保留全部进度。';
  } else {
    note.textContent = `终局地图已就位（${S.final.title || 'final-world'}）。联机同场能力取决于该原件是否已有多人接口，见说明。`;
  }
}

function renderHomeRoster() {
  const host = $('#home-roster');
  if (!host) return;
  host.innerHTML = S.maps.map((m, i) => `
    <div class="home-chip" style="--chip:${m.accent}">
      <span class="home-chip-art">${heroArt(m.heroId, m.accent)}</span>
      <i></i>
      <b>${esc(m.heroName)}</b>
      <span>${String(i + 1).padStart(2, '0')} · ${esc(m.heroLatin)}</span>
      <span>${esc(m.objectiveShort || '')}</span>
    </div>`).join('');
}

/* ------------------------------------------------------------------ 选角 */

function goSelect(mode) {
  S.mode = mode;
  const idx = S.maps.findIndex((m) => m.heroId === S.heroId);
  S.focusIndex = idx >= 0 ? idx : 0;
  if (mode === 'coop' && S.snap) {
    const me = mySeat();
    if (me && me.heroId) S.focusIndex = Math.max(0, S.maps.findIndex((m) => m.heroId === me.heroId));
  }
  renderSelect();
  show('select');
}

function takenMap() {
  const taken = new Map();
  if (S.mode === 'coop' && S.snap) {
    for (const s of S.snap.seats) {
      if (s.seatId !== S.snap.you && s.heroId) taken.set(s.heroId, s.name);
    }
  }
  return taken;
}

function renderSelect() {
  const roster = $('#roster');
  const taken = takenMap();
  $('#select-eyebrow').textContent = S.mode === 'coop' ? `四人联机 · 房间 ${S.snap ? S.snap.code : ''}` : '单人探索';
  $('#roster-hint').textContent = S.mode === 'coop'
    ? '四人必须是四个不同英雄。灰色的已被队友锁定，点开会提示占用者。'
    : '左右滑动或点击卡片查看，确认后进入玩法介绍。';

  roster.innerHTML = S.maps.map((m, i) => {
    const owner = taken.get(m.heroId);
    const selected = i === S.focusIndex;
    const done = isCleared(m.mapId);
    return `
    <button class="hero-card" role="option" aria-selected="${selected}" data-hero="${esc(m.heroId)}" data-index="${i}"
            data-taken="${owner ? 'true' : 'false'}" data-done="${done ? 'true' : 'false'}" style="--accent:${m.accent}">
      <span class="hero-index">${String(i + 1).padStart(2, '0')} · ${esc(m.heroLatin)}</span>
      ${owner ? `<span class="hero-tag">${esc(owner)} 已占</span>` : ''}
      ${done ? '<span class="hero-done">已通关</span>' : ''}
      <span class="hero-figure">${heroArt(m.heroId, m.accent)}</span>
      <span class="hero-meta">
        <span class="hero-name">${esc(m.heroName)}</span>
        <span class="hero-latin">${esc(m.title)}</span>
        <span class="hero-map">${esc(m.objectiveShort || '')}</span>
        <span class="hero-goal">${esc(m.objective)}</span>
      </span>
    </button>`;
  }).join('');

  $$('#roster .hero-card').forEach((card, i) => {
    card.addEventListener('click', () => {
      const hero = S.maps[i];
      if (card.dataset.taken === 'true') {
        toast(`${hero.heroName} 已被队友锁定，换一个`, 'warn');
        return;
      }
      S.focusIndex = i;
      updateSelectHighlight();
    });
    card.addEventListener('dblclick', () => { if (card.dataset.taken !== 'true') confirmHero(); });
  });

  const rosterEl = $('#roster');
  rosterEl.onkeydown = (ev) => {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); moveFocus(1); }
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(-1); }
    if (ev.key === 'Enter') { ev.preventDefault(); confirmHero(); }
  };
  rosterEl.onscroll = onRosterScroll;

  const randomBtn = $('#random-btn');
  randomBtn.hidden = S.mode === 'coop';
  if (S.mode === 'coop' && !S.snap) { /* 理论不会到这里 */ }

  requestAnimationFrame(() => scrollToFocus(false));
  updateSelectHighlight();
  renderProgressUI();
}

function moveFocus(delta) {
  S.focusIndex = clamp(S.focusIndex + delta, 0, S.maps.length - 1);
  scrollToFocus(true);
  updateSelectHighlight();
}

function updateSelectHighlight() {
  $$('#roster .hero-card').forEach((card, i) => card.setAttribute('aria-selected', String(i === S.focusIndex)));
  const m = S.maps[S.focusIndex];
  const taken = takenMap().get(m.heroId);
  const btn = $('#confirm-hero');
  if (S.mode === 'coop') {
    btn.textContent = taken ? '该英雄已占用' : `锁定 ${m.heroName}`;
    btn.disabled = !!taken;
  } else {
    btn.textContent = `选择 ${m.heroName}`;
    btn.disabled = false;
  }
}

let scrollRaf = 0;
function onRosterScroll() {
  if (window.innerWidth > 720) return;
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const roster = $('#roster');
    const center = roster.scrollLeft + roster.clientWidth / 2;
    let best = 0, bestDist = Infinity;
    $$('#roster .hero-card').forEach((card, i) => {
      const c = card.offsetLeft + card.offsetWidth / 2;
      const d = Math.abs(c - center);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    if (best !== S.focusIndex) { S.focusIndex = best; updateSelectHighlight(); }
  });
}

function scrollToFocus(smooth) {
  const card = $$('#roster .hero-card')[S.focusIndex];
  if (!card) return;
  if (window.innerWidth > 720) { card.scrollIntoView({ block: 'nearest' }); return; }
  card.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', inline: 'center', block: 'nearest' });
}

function randomHero() {
  const taken = takenMap();
  const pool = S.maps.map((m, i) => ({ m, i })).filter(({ m }) => !taken.has(m.heroId));
  const pick = pool[Math.floor(Math.random() * pool.length)];
  S.focusIndex = pick.i;
  scrollToFocus(true);
  updateSelectHighlight();
  toast(`随机到 ${pick.m.heroName}`);
}

async function confirmHero() {
  const map = S.maps[S.focusIndex];
  if (!map) return;
  if (S.mode === 'solo') {
    S.heroId = map.heroId;
    renderBrief();
    show('brief');
    return;
  }
  try {
    await S.client.cmd('SELECT_HERO', { heroId: map.heroId });
    S.heroId = map.heroId;
    renderLobby();
    show('lobby');
  } catch (e) {
    toast(e.message, 'bad');
  }
}

/* ------------------------------------------------------------------ 玩法介绍 */

function renderBrief() {
  const m = heroById(S.heroId);
  if (!m) return;
  $('#brief-eyebrow').textContent = `${m.heroLatin} · ${m.title}`;
  $('#brief-title').textContent = m.heroName;
  $('#brief-sub').textContent = m.subtitle || '';
  $('#brief-objective').textContent = m.objective;
  $('#brief-controls').textContent = m.controls;
  $('#brief-safe').textContent = m.safeHint;
  $('#brief-touch').textContent = PadUI.shouldShow() || S.forceTouch
    ? '已启用触屏手柄：左手摇杆移动，右手四个动作键；画面中间直接拖动转视角。'
    : '当前是鼠标键盘环境；手机或触屏设备会自动出现摇杆手柄。';
  $('#brief-media').innerHTML = heroArt(m.heroId, m.accent);
  $('#brief-media').style.setProperty('--accent', m.accent);
}

/* ------------------------------------------------------------------ 联机房间 */

async function createRoom() {
  const name = ($('#inp-name').value || '').trim() || '房主';
  try {
    S.client = makeClient();
    const data = await S.client.create(name);
    S.room = { code: data.code, token: data.token, seatId: data.seatId };
    saveSession({ code: data.code, secret: data.resumeSecret, at: Date.now() });
    S.mode = 'coop';
    toast(`房间 ${data.code} 已创建，把邀请链接发给队友`);
    goSelect('coop');
  } catch (e) {
    toast(e.message, 'bad');
  }
}

async function joinRoom() {
  const name = ($('#inp-name').value || '').trim() || '玩家';
  const code = ($('#inp-code').value || '').trim().toUpperCase();
  if (!code) { toast('先填房间码', 'warn'); return; }
  try {
    S.client = makeClient();
    const data = await S.client.join(code, name);
    S.room = { code: data.code, token: data.token, seatId: data.seatId };
    saveSession({ code: data.code, secret: data.resumeSecret, at: Date.now() });
    S.mode = 'coop';
    toast(`已加入 ${data.code}`);
    goSelect('coop');
  } catch (e) {
    toast(e.message, 'bad');
  }
}

async function resumeRoom(sess) {
  try {
    const client = new RoomClient({ onSnapshot: onSnapshot, onEvent: onRoomEvent, onStatus: onNetStatus });
    const data = await client.resume(sess.code, sess.secret);
    S.client = client;
    S.room = { code: data.code, token: data.token, seatId: data.seatId };
    S.mode = 'coop';
    saveSession({ code: data.code, secret: data.resumeSecret, at: Date.now() });
    enterCoopFlow(true);
  } catch (e) {
    clearSession();
    toast(`接回失败：${e.message}`, 'bad');
  }
}

function makeClient() {
  return new RoomClient({ onSnapshot: onSnapshot, onEvent: onRoomEvent, onStatus: onNetStatus });
}

function onNetStatus(status) {
  if (status === 'reconnecting') updateStageStatus('连接中断，正在重连…');
  if (status === 'live') refreshHud();
  if (status === 'dead') {
    toast('与房间服务的连接已断开，请刷新页面接回席位', 'bad', 6000);
  }
}

function onSnapshot(snap) {
  const prev = S.snap;
  S.snap = snap;
  updateChrome();

  if (S.mode !== 'coop') return;

  // 首次进房 → 房间里的阶段决定落到哪个页面
  if (S.view === 'enter' || S.view === 'home') enterCoopFlow(false);

  if (S.view === 'select') { renderSelect(); updateSelectHighlight(); }
  if (S.view === 'lobby') renderLobby();

  // 开局：分流到自己那张图
  if (snap.phase === 'small_maps' || snap.phase === 'consent' || snap.phase === 'preflight') {
    const seat = mySeat();
    if (seat && seat.mapId && (!S.stage || S.stageMap !== seat.mapId)) {
      if (S.view !== 'play') startCoopMap(seat);
    }
  }

  if (snap.phase === 'committed' || snap.phase === 'final') {
    if (S.view === 'play') { destroyStage(); }
    renderFinalView(snap.phase === 'final' ? 'final' : 'committed');
    show('final');
  }

  refreshHud();
  if (S.view === 'play') renderDrawer();
  if (prev && prev.phase !== snap.phase && snap.phase === 'consent') {
    toast('四个人的探索窗口都结束了，可以准备传送', 'warn', 5000);
  }
}

function onRoomEvent(payload) {
  const name = payload && payload.name;
  if (!name) return;
  const who = (seatId) => {
    const s = S.snap && S.snap.seats.find((x) => x.seatId === seatId);
    return s ? s.name : '队友';
  };
  switch (name) {
    case 'seat-joined': toast(`${payload.name || who(payload.seatId)} 加入房间`); break;
    case 'seat-left': toast(`${who(payload.seatId)} 离开房间`); break;
    case 'seat-offline': toast(`${who(payload.seatId)} 掉线了`, 'warn'); break;
    case 'map-complete': toast(`${who(payload.seatId)} 完成主任务`); break;
    case 'exploration-started': toast(`${who(payload.seatId)} 开始探索计时`); break;
    case 'consent-open': toast('全员探索结束，可以准备传送', 'warn', 5000); break;
    case 'consent-changed': if (payload.seatId !== S.snap.you && payload.consent) toast(`${who(payload.seatId)} 已同意传送`); break;
    case 'consent-withdrawn': toast(`${who(payload.seatId)} 撤回了同意`, 'warn'); break;
    case 'preload-final': runPreflight(payload.attemptId, payload.final); break;
    case 'preflight-failed': onPreflightFailed(payload); break;
    case 'transfer-committed': onTransferCommitted(payload); break;
    case 'room-restarted': toast('房主重开了一局'); refreshAfterRestart(); break;
    default: break;
  }
}

function enterCoopFlow(fromResume) {
  const snap = S.snap;
  if (!snap) return;
  if (snap.phase === 'lobby') {
    const seat = mySeat();
    if (seat && seat.heroId) { S.heroId = seat.heroId; renderLobby(); show('lobby'); }
    else { goSelect('coop'); }
    return;
  }
  const seat = mySeat();
  if (seat && seat.heroId) S.heroId = seat.heroId;
  if (snap.phase === 'committed' || snap.phase === 'final') { renderFinalView(snap.phase); show('final'); return; }
  if (seat && seat.mapId) startCoopMap(seat);
}

/* ------------------------------------------------------------------ 大厅 */

function renderLobby() {
  const snap = S.snap;
  if (!snap) return;
  $('#room-code').textContent = snap.code;

  const seatsHost = $('#seats');
  const bySeat = new Map(snap.seats.map((s) => [s.seatId, s]));
  const order = ['seat-1', 'seat-2', 'seat-3', 'seat-4'];
  seatsHost.innerHTML = order.map((id, i) => {
    const s = bySeat.get(id) || snap.seats[i];
    if (!s) {
      return `<div class="seat" data-empty="true">
        <div class="seat-head"><span class="seat-name">空席 ${i + 1}</span></div>
        <div class="seat-hero" style="opacity:.4">等待加入</div>
        <div class="seat-state"><span class="dot"></span>把房间码发给队友</div>
      </div>`;
    }
    const hero = heroById(s.heroId);
    const you = s.seatId === snap.you;
    const host = s.seatId === snap.hostSeatId;
    const state = !s.online ? ['off', '离线'] : s.ready ? ['ready', '已准备'] : ['on', '在线'];
    return `<div class="seat" data-you="${you}" data-offline="${!s.online}" style="--accent:${hero ? hero.accent : '#d9a45b'}">
      ${hero ? `<span class="seat-art">${heroArt(hero.heroId, hero.accent)}</span>` : ''}
      <div class="seat-head">
        <span class="seat-name">${esc(s.name)}${host ? ' · 房主' : ''}</span>
        ${you ? '<span class="seat-you">YOU</span>' : ''}
      </div>
      <div class="seat-hero" style="color:${hero ? hero.accent : 'inherit'}">${hero ? esc(hero.heroName) : '未选英雄'}</div>
      ${hero ? `<div class="seat-goal">${esc(hero.objectiveShort)}</div>` : ''}
      <div class="seat-state"><span class="dot dot--${state[0]}"></span>${state[1]}</div>
    </div>`;
  }).join('');

  const rules = $('#rule-list');
  if (rules) {
    const sec = (S.snap && S.snap.config && S.snap.config.explorationSeconds) || 60;
    rules.innerHTML = [
      `四人各进一张小地图，英雄不重复。`,
      `每张图的通关以原图原生任务为准，父页只读状态。`,
      `主任务完成并收尾后，每人独立获得 <b>${sec} 秒</b>探索时间，最后完成的人也拿满。`,
      `四个窗口全部结束才开放传送确认，四人明确同意才转场。`,
      `终局大地图${S.final && S.final.status === 'pending' ? '尚未交接，转场会停在预检' : '已登记'}。`
    ].map((t) => `<li>${t}</li>`).join('');
  }

  const me = mySeat();
  const g = snap.gates;
  const readyBtn = $('#ready-btn');
  if (me) {
    readyBtn.textContent = me.ready ? '取消准备' : '准备';
    readyBtn.disabled = !me.heroId;
  }
  const startBtn = $('#start-run');
  startBtn.hidden = !(me && me.seatId === snap.hostSeatId);
  startBtn.disabled = !g.canStart;

  const miss = [];
  if (g.filled < 4) miss.push(`还差 ${4 - g.filled} 位`);
  if (g.heroes < 4) miss.push('英雄未满四个不同');
  if (!g.allReady && g.filled === 4) miss.push('等待全员准备');
  $('#lobby-hint').textContent = miss.length ? miss.join(' · ') : '可以开局了：四人会被同时分流到各自的小地图。';
}

async function toggleReady() {
  const me = mySeat();
  if (!me) return;
  try { await S.client.cmd('SET_READY', { ready: !me.ready }); }
  catch (e) { toast(e.message, 'bad'); }
}

async function startRun() {
  try { await S.client.cmd('START_SMALL_MAPS'); }
  catch (e) { toast(e.message, 'bad'); }
}

async function copyInvite() {
  const url = `${location.origin}${location.pathname}?room=${S.snap ? S.snap.code : ''}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('邀请链接已复制');
  } catch (_) {
    openModal({
      eyebrow: '邀请链接',
      title: S.snap ? S.snap.code : '',
      body: `<p>浏览器没给剪贴板权限，手动复制下面这行发给队友：</p><p style="word-break:break-all;color:#f3ece0">${esc(url)}</p>`,
      actions: [{ id: 'ok', label: '知道了', kind: 'primary' }],
      dismissible: true
    });
  }
}

async function leaveRoom(confirmFirst = true) {
  if (confirmFirst) {
    openModal({
      eyebrow: '离开房间',
      title: '确认离开？',
      body: '<p>席位会被释放，队友需要等新玩家加入。已经确认的完成状态会随房间保留。</p>',
      actions: [
        { id: 'no', label: '留下', kind: 'primary' },
        { id: 'yes', label: '离开', onClick: () => leaveRoom(false) }
      ],
      dismissible: true
    });
    return;
  }
  try { if (S.client) await S.client.cmd('LEAVE_ROOM'); } catch (_) {}
  hardResetRoom();
  toast('已离开房间');
  show('home');
}

function hardResetRoom() {
  destroyStage();
  if (S.client) S.client.reset();
  S.client = null; S.room = null; S.snap = null; S.heroId = null;
  clearSession();
  updateChrome();
}

/* ------------------------------------------------------------------ 地图 */

function setLoading(info) {
  const box = $('#stage-loading');
  const bar = $('#loading-bar');
  if (!box) return;
  box.hidden = false;
  $('#loading-eyebrow').textContent = info.map ? `${info.map.heroName} · ${info.map.title}` : '载入地图';
  if (info.phase === 'loading') {
    $('#loading-title').textContent = info.seconds ? `正在装配场景 · ${info.seconds}s` : '正在装配场景';
    $('#loading-note').textContent = info.seconds && info.seconds > 20
      ? '这张图体积较大（数十 MB），首帧较慢。装配完成后会自动进入，无需刷新。'
      : '大文件首帧较慢，请稍候。载入完成前不会有任何操作响应。';
  } else if (info.phase === 'document') {
    $('#loading-title').textContent = '文档已到，正在装配资产';
  } else if (info.phase === 'ready') {
    $('#loading-title').textContent = '可以玩了';
    $('#loading-note').textContent = '先点一下画面取得键盘焦点，再按原图键位操作。';
  } else if (info.phase === 'error' || info.phase === 'adapter-error') {
    $('#loading-title').textContent = '地图没能加载';
    $('#loading-note').textContent = info.message || '请检查地图文件是否在原位，然后重试。';
  }
  if (bar) bar.style.display = info.phase === 'ready' ? 'none' : '';
}

function hideLoading() {
  const box = $('#stage-loading');
  if (!box || box.hidden) return;
  box.style.opacity = '0';
  setTimeout(() => { box.hidden = true; box.style.opacity = ''; }, 220);
}

/* manifest 里的 mapId 形如 small-hoverfly，PadUI 的配置表用短名 */
function padMapId(mapId) {
  const short = String(mapId || '').replace(/^small-/, '');
  return short || 'beetle';
}

function mountStage(mapDef, onState) {
  destroyStage();
  S.stageMap = mapDef.mapId;
  $('#stage-loading').hidden = false;
  $('#stage-banner').hidden = true;
  S.bannerShown = false;
  ambient.fadeTo(0.0001, 0.5);

  S.stage = new MapStage({
    host: $('#stage-frame'),
    map: mapDef,
    onState,
    onStatus: (info) => {
      setLoading(info);
      if (info.phase === 'ready') {
        hideLoading();
        if (!S.bannerShown) {
          S.bannerShown = true;
          banner(`${mapDef.heroName} · ${mapDef.objectiveShort}｜先点一下画面取得键盘焦点`);
        }
      }
      if (info.phase === 'error' || info.phase === 'adapter-error') {
        $('#loading-note').textContent = `${info.message || '未知错误'}｜点右下角「队伍」可重试或退出`;
      }
    }
  });
  S.stage.mount();

  /* 手机端：一根摇杆 + 四个动作键。桌面端一个控件都不建，键鼠手感保持原样。
     PadUI 自己判断该走 __PAD.set()（蜜蜂三图）还是合成键盘（金龟子）。 */
  if (S.touch) S.touch.destroy();
  S.touch = new PadUI($('#touch-root'), {
    mapId: padMapId(mapDef.mapId),
    getWin: () => (S.stage && S.stage.frame ? S.stage.frame.contentWindow : null)
  });
  if (PadUI.shouldShow() || S.forceTouch) S.touch.build();

  clearInterval(S.hudTimer);
  S.hudTimer = setInterval(refreshHud, 1000);
}

function destroyStage() {
  clearInterval(S.hudTimer);
  S.hudTimer = null;
  if (S.touch) { S.touch.destroy(); S.touch = null; }
  if (S.stage) { S.stage.destroy(); S.stage = null; }
  S.stageMap = null;
  S.track = { complete: false, safe: false, safeAt: 0, ready: false };
  S.latch = { runId: null, complete: false, safe: false };
}

/* ------------------------------ 终局大地图 ------------------------------ */

/* 终局壳层的地址：联机时带上房间号，四个人的"最后的嗡鸣"才会连进同一间权威房间。
   单人（或没有房间号）就保持原样，进去还是自带 3 名 AI 的单机局。 */
function finalEntryUrl() {
  const base = (S.final && S.final.entry) || '';
  if (!base) return base;
  const qs = new URLSearchParams();
  if (S.mode !== 'solo' && S.room && S.room.code) {
    qs.set('room', S.room.code);
    const inp = $('#inp-name');
    const nm = ((inp && inp.value) || '').trim();
    if (nm) qs.set('name', nm);
  }
  const q = qs.toString();
  if (!q) return base;
  return base + (base.includes('?') ? '&' : '?') + q;
}

/* 终局是「壳 → 大地图 / 跳瓶盖」两层 iframe，手柄要跟着当前可见的那层走 */
function finalShellDoc() {
  const f = S.finalStage && S.finalStage.frame;
  if (!f) return null;
  try { return f.contentWindow ? f.contentWindow.document : null; } catch (_) { return null; }
}

function finalPadMapId() {
  const doc = finalShellDoc();
  if (!doc) return null;
  const mini = doc.getElementById('mini');
  if (mini && !mini.hidden) return 'mini';
  return 'final';
}

function finalPadWin() {
  const doc = finalShellDoc();
  if (!doc) return null;
  const mini = doc.getElementById('mini');
  if (mini && !mini.hidden && mini.contentWindow) return mini.contentWindow;
  const world = doc.getElementById('world');
  return world && world.contentWindow ? world.contentWindow : null;
}

function mountFinalStage() {
  if (S.finalStage) return;
  if (!S.final || !S.final.entry) return;

  const def = {
    mapId: 'final-world',
    title: S.final.title || '终局大地图',
    entry: finalEntryUrl(),
    adapter: S.final.adapter,
    heroName: '终局',
    objectiveShort: S.final.sharedObjective || '带两枚瓶盖进最后的嗡鸣'
  };

  const box = $('#final-loading');
  if (box) box.hidden = false;
  const t = $('#final-loading-title');
  const n = $('#final-loading-note');
  const started = performance.now();

  S.finalStage = new MapStage({
    host: $('#final-frame'),
    map: def,
    onState: onFinalState,
    onStatus: (info) => {
      if (!t || !n) return;
      if (info.phase === 'loading') {
        const sec = info.seconds || Math.round((performance.now() - started) / 1000);
        if (sec >= 6) t.textContent = `正在打开草海 · ${sec}s`;
      } else if (info.phase === 'document') {
        t.textContent = '文档已到，正在装配地形与资产';
      } else if (info.phase === 'ready') {
        if (box) {
          box.style.opacity = '0';
          setTimeout(() => { box.hidden = true; box.style.opacity = ''; }, 260);
        }
      } else if (info.phase === 'error' || info.phase === 'adapter-error') {
        t.textContent = '终局没能加载';
        n.textContent = info.message || '检查 maps/final-world/runtime 是否在原位，然后点「重载终局」。';
      }
    }
  });
  S.finalStage.mount();
  S.finalDone = false;

  /* 终局的触屏手柄：大地图走 __PAD，跳瓶盖走合成键盘，切图时自动换配置 */
  if (S.finalPad) S.finalPad.destroy();
  S.finalPad = new PadUI($('#final-touch-root'), {
    mapId: 'final',
    getWin: finalPadWin,
    getMapId: finalPadMapId
  });
  if (PadUI.shouldShow() || S.forceTouch) S.finalPad.build();
}

function destroyFinalStage() {
  if (S.finalPad) { S.finalPad.destroy(); S.finalPad = null; }
  if (S.finalStage) { S.finalStage.destroy(); S.finalStage = null; }
  S.finalDone = false;
  const box = $('#final-loading');
  if (box) { box.hidden = false; box.style.opacity = ''; }
  const foot = $('#final-hud-foot');
  if (foot) { foot.hidden = true; foot.textContent = ''; }
  const sub = $('#final-hud-sub');
  if (sub) sub.textContent = '带两枚瓶盖回传送门，按 F 进入';
}

function onFinalState(state) {
  const sub = $('#final-hud-sub');
  const foot = $('#final-hud-foot');

  if (sub) {
    if (state.complete === true) sub.textContent = '最后的嗡鸣 · 已通关';
    else if (state.ready) sub.textContent = '大地图 · 带两枚瓶盖回传送门，按 F 进入最后的嗡鸣';
    else sub.textContent = '正在装配…';
  }

  if (state.complete === true && !S.finalDone) {
    S.finalDone = true;
    if (foot) {
      foot.hidden = false;
      foot.textContent = '终局通关 · 四席结果已记录，可以回首页开新局';
    }
    toast('终局通关', 'ok', 6000);
  }
}

function banner(text, ms = 4200) {
  const b = $('#stage-banner');
  if (!b) return;
  b.textContent = text;
  b.hidden = false;
  clearTimeout(banner._t);
  banner._t = setTimeout(() => { b.hidden = true; }, ms);
}

/* -------------------------- 单人存档（四图进度） -------------------------- */
/* 只记「哪张图通关了」，记在原图外面 —— 四张原图自己都没有存档接口，
   关掉标签页就重来。这样做的效果是：今天打蜜蜂、明天打蚜蝇，
   四张各通一次，大地图解锁；中途退出不会把已通关的角色清掉。 */

const progressMaps = () => (S.progress && S.progress.maps) || {};
const mapProgress = (mapId) => progressMaps()[mapId] || null;
const isCleared = (mapId) => { const p = mapProgress(mapId); return !!(p && p.complete); };
const clearedMaps = () => S.maps.filter((m) => isCleared(m.mapId));
const clearedCount = () => clearedMaps().length;
const missingMaps = () => S.maps.filter((m) => !isCleared(m.mapId));
const allCleared = () => S.maps.length > 0 && clearedCount() === S.maps.length;

function markMapProgress(mapId, patch) {
  if (!mapId) return;
  const maps = { ...progressMaps() };
  const prev = maps[mapId] || {};
  const next = { ...prev, ...patch };
  if (JSON.stringify(next) === JSON.stringify(prev)) return;
  maps[mapId] = next;
  S.progress = { v: 1, maps, updatedAt: Date.now() };
  saveProgress(S.progress);
  renderProgressUI();
}

function progressText() {
  const total = S.maps.length || 4;
  const done = clearedCount();
  if (!done) return `单人存档：还没有通关记录（每张图打完会自动记下，共 ${total} 张）`;
  if (done >= total) return `单人存档：${done} / ${total} 全部通关 · 大地图已解锁`;
  return `单人存档：${done} / ${total} 已通关 · 还差 ${missingMaps().map((m) => m.heroName).join('、')}`;
}

function renderProgressUI() {
  const bar = $('#solo-progress');
  const enter = $('#enter-final-btn');
  const clearBtn = $('#clear-progress-btn');
  const solo = S.mode === 'solo';

  if (bar) {
    bar.hidden = !solo;
    bar.dataset.done = String(allCleared());
    bar.textContent = progressText();
  }
  if (enter) enter.hidden = !(solo && allCleared());
  if (clearBtn) clearBtn.hidden = !(solo && clearedCount() > 0);
  $$('#roster .hero-card').forEach((card) => {
    const m = S.maps[Number(card.dataset.index)];
    if (!m) return;
    card.dataset.done = String(isCleared(m.mapId));
    const tag = card.querySelector('.hero-done');
    if (tag) tag.hidden = !isCleared(m.mapId);
  });
}

function confirmClearProgress() {
  const done = clearedCount();
  openModal({
    eyebrow: '单人存档',
    title: '清空通关记录？',
    body: `<p>会删掉这 ${done} 张图的通关标记，大地图重新上锁。原图内部进度本来就不保留，所以删掉的只是"通关过"这个记录本身。</p>`,
    actions: [
      { id: 'back', label: '保留', kind: 'primary' },
      {
        id: 'clear', label: '清空', onClick: () => {
          clearProgress();
          S.progress = { v: 1, maps: {}, updatedAt: 0 };
          renderSelect();
          toast('单人存档已清空');
        }
      }
    ],
    dismissible: true
  });
}

/* 四张全通后从选角页直接开大地图（单人走这条路，联机走提交转场那条） */
function startSoloFinal() {
  if (!allCleared()) {
    toast(`还差 ${missingMaps().map((m) => m.heroName).join('、')} 没通关`, 'warn');
    return;
  }
  if (!S.final || S.final.status === 'pending' || !S.final.entry) {
    toast('清单里还没有登记终局大地图', 'bad', 5000);
    return;
  }
  S.mode = 'solo';
  renderFinalView('final');
  show('final');
}

/* -------------------------------- 单人 -------------------------------- */

function startSoloMap() {
  const m = heroById(S.heroId);
  if (!m) return;
  S.mode = 'solo';
  S.track = { complete: false, safe: false, safeAt: 0, ready: false };
  renderPlayChrome();
  show('play');
  mountStage(m, onSoloState);
  renderDrawer();
}

function onSoloState(state) {
  S.track.ready = !!state.ready;
  const map = heroById(S.heroId);
  /* 完成的一瞬间就落盘，不等玩家点"结束本图" ——
     有人打完直接关标签页，那时候再写就来不及了。 */
  if (state.ready && state.complete === true) {
    if (map) markMapProgress(map.mapId, { complete: true, at: Date.now(), heroName: map.heroName });
    if (!S.track.complete) {
      S.track.complete = true;
      toast(allCleared() ? '主任务完成 · 四张地图都通了，大地图已解锁' : '主任务完成 · 已记入单人存档，可以继续探索或结束本图', 'warn', 6000);
    }
  }
  if (state.ready && state.complete === true && state.safeToOfferTransition && !S.track.safe) {
    S.track.safe = true;
    S.track.safeAt = Date.now();
    if (map) markMapProgress(map.mapId, { safe: true, safeAt: S.track.safeAt });
    banner('过场结束 · 本图已完整收尾，可以结束本图换英雄');
  }
  refreshHud();
  renderDrawer();
}

function endSoloMap(confirmFirst = true) {
  if (confirmFirst && !S.track.complete) {
    openModal({
      eyebrow: '结束本图',
      title: '这张图还没完成',
      body: '<p>现在结束不算通关，这张图不会记入单人存档；已经通关的角色不受影响。原图内部进度本来就不保留，下次进来仍从头开始。</p>',
      actions: [
        { id: 'back', label: '继续玩', kind: 'primary' },
        { id: 'end', label: '仍然结束', onClick: () => endSoloMap(false) }
      ],
      dismissible: true
    });
    return;
  }
  /* destroyStage() 会把 S.track 重置成"没完成"，所以这两个判断必须在它之前取好，
     否则打完再点"结束本图"会被当成未完成退出（提示错、还漏了一次写档）。 */
  const wasComplete = S.track.complete;
  const map = heroById(S.heroId);
  destroyStage();
  ambient.fadeTo(0.028, 0.8);
  if (wasComplete) {
    if (map) markMapProgress(map.mapId, { complete: true, at: Date.now(), heroName: map.heroName });
    toast(allCleared() ? '已记录本图完成 · 四张全通，回选角页点「进入大地图」' : `已记录本图完成 · ${clearedCount()} / ${S.maps.length}`, 'warn', 6000);
  } else {
    toast('本图未完成退出');
  }
  goSelect('solo');
}

/* -------------------------------- 联机 -------------------------------- */

function startCoopMap(seat) {
  const m = mapsById()[seat.mapId];
  if (!m) { toast('找不到本席位的地图', 'bad'); return; }
  S.mode = 'coop';
  S.heroId = seat.heroId;
  S.latch = { runId: S.snap ? S.snap.runId : null, complete: !!seat.complete, safe: !!seat.safe };
  renderPlayChrome();
  show('play');
  mountStage(m, onCoopState);
  renderDrawer();
}

function onCoopState(state) {
  const seat = mySeat();
  if (!seat) return;
  S.track.ready = !!state.ready;

  const runId = S.snap ? S.snap.runId : null;
  if (S.latch.runId !== runId) S.latch = { runId, complete: !!seat.complete, safe: !!seat.safe };

  if (state.ready && state.complete === true && !S.latch.complete && !seat.complete) {
    S.latch.complete = true;
    S.client.cmd('SMALL_MAP_COMPLETE', { mapId: seat.mapId }).catch((e) => {
      S.latch.complete = false;
      toast(`完成上报失败：${e.message}`, 'bad');
    });
  }
  if (state.ready && state.complete === true && state.safeToOfferTransition === true && !S.latch.safe && !seat.safe) {
    S.latch.safe = true;
    S.client.cmd('SMALL_MAP_SAFE_FINISH', { mapId: seat.mapId }).catch((e) => {
      S.latch.safe = false;
      toast(`收尾上报失败：${e.message}`, 'bad');
    });
    banner('过场结束 · 服务端已开始计算你的个人探索时间');
  }
  refreshHud();
  renderDrawer();
}

function renderPlayChrome() {
  const m = heroById(S.heroId);
  document.documentElement.style.setProperty('--accent', m ? m.accent : '#d9a45b');
}

/* ------------------------------------------------------------------ HUD */

function refreshHud() {
  if (S.view !== 'play') return;
  const statusEl = $('#stage-status');
  if (!statusEl) return;

  if (S.mode === 'solo') {
    statusEl.textContent = soloStatusText();
    return;
  }
  const seat = mySeat();
  if (!seat || !S.snap) { statusEl.textContent = '连接中…'; return; }
  statusEl.textContent = coopStatusText(seat);
  const dot = $('#pill-dot');
  if (dot) dot.dataset.alert = String(needsAttention(seat));
}

function soloStatusText() {
  const t = S.track;
  if (!t.ready) return '正在载入地图…';
  if (!t.complete) return '主任务进行中';
  if (!t.safe) return '收尾中 · 等原图过场结束';
  return `已完整通关 · 探索 ${fmtClock(Date.now() - t.safeAt)}`;
}

function coopStatusText(seat) {
  if (!seat.complete) return '主任务进行中';
  if (!seat.safe) return '收尾中 · 等原图过场结束';
  const exp = seat.exploration;
  if (!exp) return '等待服务端写入探索窗口';
  const left = exp.deadline - (S.client ? S.client.serverNow() : Date.now());
  if (left > 0) return `个人探索 ${fmtClock(left)}`;
  if (seat.consent) return '已同意传送 · 等待队友';
  if (!S.snap.gates.allComplete) return '探索结束 · 等待队友完成';
  if (!S.snap.gates.allWindowsClosed) return '探索结束 · 等待队友探索结束';
  return '探索结束 · 可准备传送';
}

function needsAttention(seat) {
  if (S.mode !== 'coop') return S.track.complete && S.track.safe === false;
  if (!seat) return false;
  if (S.snap && S.snap.gates.canConsent && !seat.consent) return true;
  return false;
}

function updateStageStatus(text) {
  const el2 = $('#stage-status');
  if (el2) el2.textContent = text;
}

/* ------------------------------------------------------------------ 队伍抽屉 */

function toggleTeam(force) {
  const drawer = $('#team-drawer');
  if (!drawer) return;
  const open = force !== undefined ? force : drawer.dataset.open !== 'true';
  drawer.dataset.open = String(open);
  drawer.hidden = false;
  if (open) { renderDrawer(); }
  else {
    setTimeout(() => { if (drawer.dataset.open !== 'true') drawer.hidden = true; }, 260);
    if (S.stage) S.stage.focusFrame();
  }
}

function renderDrawer() {
  const drawer = $('#team-drawer');
  if (!drawer || drawer.dataset.open !== 'true') return;
  const body = $('#drawer-body');
  const foot = $('#drawer-foot');
  $('#drawer-eyebrow').textContent = S.mode === 'solo' ? '本图状态' : '队伍与传送';

  if (S.mode === 'solo') {
    const m = heroById(S.heroId);
    const done = m ? isCleared(m.mapId) : false;
    body.innerHTML = `
      <div class="crew-row"><span class="dot dot--on"></span>
        <div class="crew-hero"><b>${esc(m ? m.heroName : '')}</b><span>${esc(m ? m.title : '')}</span></div>
        <div class="crew-state">${esc(soloStatusText())}</div></div>
      <dl class="drawer-detail">
        <div><dt>本图目标</dt><dd>${esc(m ? m.objectiveShort : '')}</dd></div>
        <div><dt>操作</dt><dd>${esc(m ? m.controls : '')}</dd></div>
        <div><dt>收尾</dt><dd>${esc(m ? m.safeHint : '')}</dd></div>
        <div><dt>总进度</dt><dd>${esc(`${clearedCount()} / ${S.maps.length} 已通关`)}${
          done ? ' · 本图已记入存档' : ''}</dd></div>
      </dl>
      <p class="lobby-hint">单人没有传送倒计时：完成、继续探索或结束本图都由你决定。完成即写入本地存档，退出不会丢。${allCleared() ? '四张都通了，可以直接进大地图。' : ''}</p>`;
    foot.innerHTML = `
      <button class="cta cta--primary cta--compact" data-action="end-map">结束本图</button>
      <button class="ghost-btn" data-action="back-select">换英雄</button>
      ${allCleared() ? '<button class="ghost-btn" data-action="enter-final">进入大地图</button>' : ''}`;
    return;
  }

  const snap = S.snap;
  if (!snap) { body.innerHTML = '<p class="lobby-hint">正在连接房间…</p>'; return; }
  const g = snap.gates;
  body.innerHTML = snap.seats.map((s) => {
    const hero = heroById(s.heroId);
    const you = s.seatId === snap.you;
    return `<div class="crew-row">
      <span class="dot ${s.online ? (s.consent ? 'dot--ready' : 'dot--on') : 'dot--off'}"></span>
      <div class="crew-hero"><b>${esc(hero ? hero.heroName : '未选')}${you ? ' · 你' : ''}</b><span>${esc(s.name)}</span></div>
      <div class="crew-state" data-hot="${!!(s.complete && !s.consent)}">${crewStateText(s, snap)}</div>
    </div>`;
  }).join('') + `<p class="lobby-hint" style="margin-top:10px">完成 ${snap.seats.filter((s) => s.complete).length}/4 · 同意 ${g.consents}/4</p>`;

  const me = mySeat();
  const btns = [];
  if (me && g.canConsent && !me.consent) {
    btns.push('<button class="cta cta--primary cta--compact" data-action="consent-open">准备传送</button>');
    btns.push('<button class="ghost-btn" data-action="toggle-team">继续探索</button>');
  } else if (me && me.consent) {
    btns.push('<div class="lobby-hint">已同意传送，等待其他队友。转场提交前可以撤回。</div>');
    btns.push('<button class="ghost-btn" data-action="consent-withdraw">撤回同意</button>');
  } else {
    btns.push(`<div class="lobby-hint">${esc(drawerHint(me, snap))}</div>`);
    btns.push('<button class="ghost-btn" data-action="toggle-team">继续探索</button>');
  }
  foot.innerHTML = btns.join('');
}

function drawerHint(me, snap) {
  if (!me) return '';
  if (!me.complete) return '完成本图主任务后，服务端会为你单独开一段探索时间。';
  if (!me.safe) return '主任务已完成，正在等原图过场收尾；收尾报告后开始计时。';
  if (!snap.gates.allComplete) return '你的探索时间在走，也可以等队友完成。';
  if (!snap.gates.allWindowsClosed) return '等待队友的探索窗口结束，之后才开放传送确认。';
  return '门槛已满足。';
}

function crewStateText(s, snap) {
  if (!s.online) return '离线';
  if (s.consent) return '已同意';
  if (!s.complete) return '进行中';
  if (!s.safe) return '收尾中';
  const exp = s.exploration;
  if (!exp) return '已完成';
  const left = exp.deadline - (S.client ? S.client.serverNow() : Date.now());
  if (left > 0) return fmtClock(left);
  return '探索完';
}

/* ------------------------------------------------------------------ 传送 / 终局 */

function openConsentModal() {
  const snap = S.snap;
  if (!snap) return;
  const rows = snap.seats.map((s) => {
    const hero = heroById(s.heroId);
    const st = s.consent ? '已同意' : s.complete ? (s.exploration && snap.serverNow >= s.exploration.deadline ? '探索结束' : '探索中') : '进行中';
    return `<div class="crew-row"><span class="dot ${s.consent ? 'dot--ready' : 'dot--on'}"></span>
      <div class="crew-hero"><b>${esc(hero ? hero.heroName : '')}</b><span>${esc(s.name)}</span></div>
      <div class="crew-state">${st}</div></div>`;
  }).join('');

  openModal({
    eyebrow: '传送确认',
    title: '准备好去同一片荒原了吗',
    body: `<p>四个人都同意后，服务端才会统一下发预检与转场。提交之前随时可以撤回。</p>
      <div class="modal-list">${rows}</div>
      ${S.final && S.final.status === 'pending' ? '<p style="color:#d9a45b">终局大地图尚未交接：同意会被记录，转场会停在预检并保留进度。</p>' : ''}`,
    actions: [
      { id: 'yes', label: '同意传送', kind: 'primary', onClick: () => sendConsent(true) },
      { id: 'no', label: '继续探索' }
    ],
    dismissible: true
  });
}

function sendConsent(accepted) {
  if (!S.client) return;
  S.client.cmd('SET_TRANSFER_CONSENT', { accepted }).catch((e) => toast(e.message, 'bad'));
}

async function runPreflight(attemptId, final) {
  let ok = false;
  let reason = 'final-map-pending';
  if (final && final.status === 'ok' && final.entry) {
    try {
      const res = await fetch(final.entry, { method: 'GET', headers: { Range: 'bytes=0-1023' }, cache: 'no-store' });
      ok = res.ok || res.status === 206;
      reason = ok ? null : `final-http-${res.status}`;
    } catch (e) {
      reason = 'final-unreachable';
    }
  } else if (final) {
    reason = final.reason || final.status || 'final-map-pending';
  }
  try { await S.client.cmd('FINAL_PREFLIGHT_RESULT', { attemptId, ok, reason }); }
  catch (e) { /* 旧一轮预检会返回 STALE_ATTEMPT，忽略 */ }
}

function onPreflightFailed(payload) {
  S.lastPreflightReason = payload.blockReason || 'preflight-failed';
  const isPendingFinal = String(S.lastPreflightReason).includes('final');
  openModal({
    eyebrow: '终局预检',
    title: isPendingFinal ? '终局大地图尚未交接' : '预检没有通过',
    body: `<p>${isPendingFinal
      ? '四个席位的主任务与探索窗口都已经完成并记录在服务端。转场停在预检这一步，等大地图原件到齐后重试即可，不需要重打小地图。'
      : '有客户端的终局资源或连接检查没通过。完成状态全部保留，可以重试。'}</p>
      <p class="lobby-hint">原因码：${esc(S.lastPreflightReason)}</p>`,
    actions: [
      { id: 'stay', label: '继续探索', kind: 'primary' },
      { id: 'detail', label: '查看队伍详情', onClick: () => { toggleTeam(true); } },
      { id: 'home', label: '回首页', onClick: () => { hardResetRoom(); show('home'); } }
    ],
    dismissible: true
  });
}

function onTransferCommitted(payload) {
  destroyStage();
  renderFinalView('committed', payload);
  show('final');
}

function renderFinalView(kind, payload = null) {
  const snap = S.snap;
  const title = $('#final-title');
  const lede = $('#final-lede');
  const grid = $('#final-grid');
  const note = $('#final-note');

  /* 转场已经提交、并且清单里登记了终局原件时，这里换成真地图；
     其余情况（预检没过 / 原件没到）仍然显示文字面板。 */
  const live = (kind === 'committed' || kind === 'final')
    && S.final && S.final.status !== 'pending' && !!S.final.entry;
  const view = $('[data-view="final"]');
  if (view) view.classList.toggle('is-live', !!live);
  const panel = $('#final-panel');
  if (panel) panel.hidden = !!live;
  const stageBox = $('#final-stage');
  if (stageBox) stageBox.hidden = !live;
  if (live) mountFinalStage(); else destroyFinalStage();

  /* 单人进终局时没有"队伍"（只有你自己），换成能退出去的按钮 */
  const teamBtn = $('.final-hud-right [data-action="toggle-team"]');
  const exitBtn = $('#final-exit-btn');
  if (teamBtn) teamBtn.textContent = S.mode === 'solo' ? '本图状态' : '队伍';
  if (exitBtn) exitBtn.hidden = S.mode !== 'solo';

  if (kind === 'committed') {
    title.textContent = '转场已提交，正在打开终局';
    lede.textContent = '服务端已经生成唯一的终局实例与四位出生位。接下来每台设备加载同一份终局原件：先在大地图收集两枚瓶盖，回到传送门按确认键（F / 手柄右确认）进入最后的嗡鸣。';
  } else if (kind === 'final') {
    title.textContent = '终局进行中';
    lede.textContent = '终局大地图已经在你这一端跑起来了。谁想下去挑战谁自己按确认键，其余人继续在地图里飞。';
  } else {
    const pending = S.final && S.final.status === 'pending';
    title.textContent = pending ? '终局大地图尚未交接' : '预检未通过';
    lede.textContent = pending
      ? '四席的主任务与探索窗口已全部完成并记录在服务端。转场停在预检，等大地图原件到齐后重试，不需要重打小地图。'
      : '有客户端的资源或连接检查未通过，完成状态全部保留，可以重试。';
  }

  if (snap) {
    grid.innerHTML = snap.seats.map((s) => {
      const hero = heroById(s.heroId);
      const exp = s.exploration;
      const done = s.complete ? (exp ? `探索 ${Math.round((exp.deadline - exp.startedAt) / 1000)}s` : '已完成') : '未完成';
      return `<div class="final-cell">
        <b style="color:${hero ? hero.accent : 'inherit'}">${esc(hero ? hero.heroName : '')} · ${esc(s.name)}</b>
        <span>${done} · ${s.consent ? '同意传送' : '未同意'}</span>
      </div>`;
    }).join('');
  }

  const bits = [];
  if (snap && snap.transitionId) bits.push(`transitionId ${snap.transitionId}`);
  if (snap && snap.finalInstanceId) bits.push(`finalInstanceId ${snap.finalInstanceId}`);
  if (S.lastPreflightReason) bits.push(`预检原因 ${S.lastPreflightReason}`);
  bits.push(`终局原件 ${S.final && S.final.entry ? S.final.entry : '未提供'}`);
  note.textContent = bits.join(' · ');
}

/* ------------------------------------------------------------------ 全局交互 */

function bindGlobal() {
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    onAction(action, btn, ev);
  });

  document.addEventListener('keydown', (ev) => {
    if (S.view === 'play' && !$('#modal-root').hidden) return;
    if (S.view === 'play' && (ev.key === 't' || ev.key === 'T') && ev.target.tagName !== 'INPUT') {
      if ((ev.ctrlKey || ev.metaKey || ev.altKey)) return;
      ev.preventDefault();
      toggleTeam();
      return;
    }
    if (ev.key === 'Escape') {
      const drawer = $('#team-drawer');
      if (drawer && drawer.dataset.open === 'true' && $('#modal-root').hidden) { toggleTeam(false); return; }
      if (S.view === 'help') { show(S.mode === 'coop' && S.stage ? 'play' : 'home'); return; }
    }
  }, true);
}

function onAction(action, btn, ev) {
  switch (action) {
    case 'home':
      if (S.stage) { toast('先结束本图再回首页', 'warn'); return; }
      show('home');
      break;
    case 'mode-coop': S.mode = 'coop'; show('enter'); break;
    case 'mode-solo': S.mode = 'solo'; goSelect('solo'); break;
    case 'back-home': show('home'); break;
    case 'random-hero': randomHero(); break;
    case 'confirm-hero': confirmHero(); break;
    case 'back-select':
      if (S.mode === 'coop' && S.snap) { renderLobby(); show('lobby'); }
      else { destroyStage(); goSelect('solo'); }
      break;
    case 'start-map': startSoloMap(); break;
    case 'create-room': createRoom(); break;
    case 'join-room': joinRoom(); break;
    case 'leave-room': leaveRoom(); break;
    case 'copy-invite': copyInvite(); break;
    case 'toggle-ready': toggleReady(); break;
    case 'start-run': startRun(); break;
    case 'toggle-team': toggleTeam(); break;
    case 'end-map': endSoloMap(); break;
    case 'enter-final': startSoloFinal(); break;
    case 'clear-progress': confirmClearProgress(); break;
    case 'final-exit':
      destroyFinalStage();
      goSelect('solo');
      break;
    case 'consent-open': openConsentModal(); break;
    case 'consent-withdraw': sendConsent(false); toggleTeam(true); break;
    case 'retry-preflight': retryPreflight(); break;
    case 'final-reload':
      destroyFinalStage();
      renderFinalView(S.snap && S.snap.phase === 'final' ? 'final' : 'committed');
      break;
    case 'leave-to-home':
      if (S.mode === 'coop') { hardResetRoom(); show('home'); } else show('home');
      break;
    case 'help': S.prevView = S.view; show('help'); break;
    case 'close-help': show(S.prevView || 'home'); break;
    case 'sound': toggleSound(); break;
    default: break;
  }
}

async function retryPreflight() {
  if (!S.client) return;
  try {
    await S.client.cmd('RETRY_PREFLIGHT');
    toast('已重新发起预检');
  } catch (e) {
    toast(e.message, 'bad');
  }
}

function toggleSound() {
  ambient.setEnabled(!ambient.enabled);
  const prefs = loadPrefs();
  prefs.sound = ambient.enabled;
  savePrefs(prefs);
  updateSoundBtn();
}

function updateSoundBtn() {
  const btn = $('#sound-btn');
  if (!btn) return;
  const prefs = loadPrefs();
  if (prefs.sound === false) ambient.enabled = false;
  btn.textContent = ambient.enabled ? '声音 开' : '声音 关';
  btn.setAttribute('aria-pressed', String(ambient.enabled));
}

function refreshAfterRestart() {
  destroyStage();
  renderLobby();
  show('lobby');
}

/* ------------------------------------------------------------------ go */

// 调试入口：只读暴露状态，便于本地联调与自动化探针（不参与任何玩法逻辑）
window.__caohai = {
  state: S,
  snapshot: () => S.snap,
  cmd: (type, payload = {}) => (S.client ? S.client.cmd(type, payload) : Promise.reject(new Error('no room'))),
  stage: () => S.stage,
  pad: () => S.finalPad || S.touch,
  padState: () => {
    const p = S.finalPad || S.touch;
    return p ? p.state : null;
  },
  finalEntryUrl: () => finalEntryUrl()
};

boot();

// 移动端旋转 / 尺寸变化：重算触控层是否需要（小地图与终局各一份）
window.addEventListener('resize', () => {
  const want = PadUI.shouldShow() || S.forceTouch;
  for (const ctl of [S.touch, S.finalPad]) {
    if (!ctl) continue;
    if (want && !ctl.enabled) ctl.build();
    if (!want && ctl.enabled) ctl.destroy();
  }
});
