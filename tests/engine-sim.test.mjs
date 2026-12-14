// Simulador do motor de atraso REAL (extension/latency/*.js: controlador do ZeroDelay + engine.js
// com as mudanças do YT AdBlock) contra um player do YouTube simulado.
//
// Modelo da live: trechos de SEG s publicados com INGEST s de atraso do streamer; o player baixa
// trechos até ter READAHEAD s à frente (15 s ≈ Chrome; 3 s ≈ Safari com pouco buffer); se a
// reprodução alcança o fim do buffer, trava até ter 1 s de novo. O "atraso" é relógio − posição,
// como o YouTube mostra em live_latency_secs; "buffer" é o buffer_health_seconds.
//
//   node tests/engine-sim.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = new URL('../extension/', import.meta.url);
const FILES = ['latency/controller.js', 'latency/telemetry.js', 'latency/rate-applier.js', 'latency/engine.js']
  .map((f) => readFileSync(new URL(f, ROOT), 'utf8'));
const settingsModule = { exports: {} };
new Function('module', 'globalThis', readFileSync(new URL('latency/settings.js', ROOT), 'utf8'))(settingsModule, {});
const S = settingsModule.exports;

// ------------------------------------------------------------------ DOM mínimo

class El {
  constructor(tag) {
    this.tagName = tag; this.style = {}; this.children = []; this.parentNode = null; this.attrs = {};
    this.textContent = '';
    const self = this;
    this.classList = { list: new Set(), add: (...c) => c.forEach((x) => self.classList.list.add(x)), contains: (c) => self.classList.list.has(c) };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener() {}
  appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  insertBefore(c, ref) {
    if (c.parentNode) c.remove();
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; } }
  contains(c) { for (let n = c; n; n = n.parentNode) if (n === this) return true; return false; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n.isRoot) return true; return false; }
  getBoundingClientRect() { return { width: this.hidden ? 0 : 40, height: this.hidden ? 0 : 20 }; }
}

// ------------------------------------------------------------------ simulação

function simulate({
  seconds = 180, seg = 5, ingest = 4, readahead = 15, startLatency = 19, jitter = 0, seed = 1,
  mode = 'auto', extra = {}, extension = true,
  badgeArea = true, ignoreRate = false, ignoreSeekToLive = false, heartbeat = true,
  events = {},   // { dvrAt, adFrom, adTo, userRateAt }
} = {}) {
  const DT = 50;
  const START = 1_790_000_000_000;
  let clock = START;                           // ms (relógio da "parede", época real)
  const wall = () => clock / 1000;
  const timers = [];
  const bus = {};
  const on = (type, fn) => (bus[type] ||= []).push(fn);
  const fire = (type, detail) => (bus[type] || []).slice().forEach((fn) => fn({ type, detail }));

  // --- rede e player
  let position = wall() - startLatency;
  // Trecho k (conteúdo de k·seg a (k+1)·seg) fica disponível ingest s depois de terminar,
  // mais um atraso aleatório de até `jitter` s (rede/servidor), sempre em ordem.
  let rnd = seed >>> 0;
  const random = () => ((rnd = (Math.imul(rnd, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const delays = new Map();
  const readyAt = (k) => {
    if (!delays.has(k)) delays.set(k, jitter ? random() * jitter : 0);
    return (k + 1) * seg + ingest + delays.get(k);
  };
  let head = Math.floor((wall() - ingest) / seg) - 1;   // último trecho disponível
  const available = () => {
    while (readyAt(head + 1) <= wall()) head++;
    return (head + 1) * seg;
  };
  let downloaded = Math.min(available(), position + readahead);
  let stalled = false;
  let paused = false;
  let userBehind = false;
  // Como o YouTube: fora do ao vivo (DVR, depois de anúncio, depois de pausa) o
  // live_latency_secs vira "0.00s"; o ingestionTime continua certo.
  const atHead = () => !userBehind && wall() - position < startLatency + 8;
  const classes = new Set(['html5-video-player']);
  const stats = { stalls: 0, setRateCalls: 0, seekToLive: 0, latency: [], minRate: 1, maxRate: 1, ratesDuringAd: new Set() };

  const videoListeners = {};
  const video = new El('video');
  Object.assign(video, {
    playbackRate: 1, readyState: 4, currentSrc: 'blob:live',
    addEventListener: (t, fn) => (videoListeners[t] ||= []).push(fn),
    removeEventListener: (t, fn) => { videoListeners[t] = (videoListeners[t] || []).filter((f) => f !== fn); },
    get buffered() { return { length: 1, start: () => 0, end: () => downloaded }; },
  });
  Object.defineProperty(video, 'paused', { get: () => paused });
  Object.defineProperty(video, 'currentTime', {
    get: () => position,
    set: (x) => { position = x; (videoListeners.seeking || []).forEach((fn) => fn({})); },
  });
  const vfire = (t) => (videoListeners[t] || []).forEach((fn) => fn({}));

  const player = new El('div');
  player.isRoot = true;
  player.classList = { contains: (c) => classes.has(c), add() {} };
  const area = new El('div');
  const badge = new El('button');
  if (badgeArea) { player.appendChild(area); area.appendChild(badge); }
  video.parentNode = player;
  Object.assign(player, {
    querySelector: (sel) => {
      if (sel.startsWith('video')) return video;
      if (sel.includes('ytp-time-wrapper')) return badgeArea ? area : null;
      if (sel.includes('ytp-live-badge')) return badgeArea ? badge : null;
      return null;
    },
    getStatsForNerds: () => ({
      live_latency_style: '',
      live_latency_secs: atHead() ? `${(wall() - position).toFixed(2)}s` : '0.00s',
      buffer_health_seconds: `${Math.max(0, downloaded - position).toFixed(2)} s`,
    }),
    getProgressState: () => ({ isAtLiveHead: atHead(), current: position, seekableEnd: available(), ingestionTime: position }),
    getVideoData: () => ({ isLive: true, video_id: 'sim', channel_id: 'c' }),
    getPlayerResponse: () => ({ streamingData: { adaptiveFormats: [{ targetDurationSec: seg }, { targetDurationSec: seg }] } }),
    getPlaybackRate: () => video.playbackRate,
    setPlaybackRate: (r) => { stats.setRateCalls++; if (!ignoreRate) video.playbackRate = r; },
    seekToLiveHead: () => {
      stats.seekToLive++;
      if (ignoreSeekToLive) return;
      position = wall() - startLatency;
      downloaded = Math.min(available(), Math.max(downloaded, position));
      vfire('seeking');
    },
    playVideo: () => { if (paused) { paused = false; vfire('play'); } },
    getPlayerStateObject: () => ({ isPlaying: !paused && !stalled }),
  });

  // --- contexto da página
  const html = new El('html');
  class FakeDate extends Date { static now() { return clock; } }
  const ctx = {
    console: { warn() {}, log() {} }, JSON, Math, Number, String, Array, Object, Set, WeakMap, Promise, URL, isFinite,
    Date: FakeDate,
    setInterval: (fn, ms) => { const t = { fn, ms, next: clock + ms, repeat: true }; timers.push(t); return t; },
    clearInterval: (t) => { if (t) t.dead = true; },
    setTimeout: (fn, ms) => { const t = { fn, ms, next: clock + ms, repeat: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.dead = true; },
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
    navigator: { userAgent: 'sim', clipboard: { writeText: async () => {} } },
    location: { pathname: '/watch' },
    document: {
      hidden: false, visibilityState: 'visible', documentElement: html,
      getElementById: (id) => (id === 'movie_player' ? player : null),
      getElementsByTagName: () => [],
      createElement: (tag) => new El(tag),
      addEventListener: (type, fn) => on(type, fn),
      dispatchEvent: (e) => { fire(e.type, e.detail); return true; },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  if (extension) for (const src of FILES) vm.runInContext(src, ctx);

  // --- "ponte": manda as configurações quando o motor acha o player e a cada 30 s
  const settings = S.resolve({ ...S.presetWrites(mode), ...S.writesFor(extra) });
  const sendSettings = () => ctx.document.dispatchEvent(new ctx.CustomEvent('_live_catch_up_load_settings', { detail: JSON.stringify(settings) }));
  on('_live_catch_up_init', sendSettings);
  let lastHeartbeat = clock;

  let lastTimeupdate = clock;
  for (let step = 0; step < (seconds * 1000) / DT; step++) {
    clock += DT;
    const t = (clock - START) / 1000;

    // eventos do cenário
    if (events.dvrAt !== undefined && !userBehind && t >= events.dvrAt) { userBehind = true; video.currentTime = position - 60; }
    const inAd = events.adFrom !== undefined && t >= events.adFrom && t < events.adTo;
    if (inAd && !classes.has('ad-showing')) { classes.add('ad-showing'); video.playbackRate = 16; }
    if (!inAd && classes.has('ad-showing')) { classes.delete('ad-showing'); video.playbackRate = 1; }
    if (events.pauseAt !== undefined && t >= events.pauseAt && t < events.pauseAt + 0.06) { paused = true; vfire('pause'); }
    if (events.pauseAt !== undefined && paused && t >= events.pauseAt + events.pauseFor) { paused = false; vfire('play'); }
    if (events.userRateAt !== undefined && t >= events.userRateAt && t < events.userRateAt + 0.06) video.playbackRate = 1.5;

    // rede: baixa trechos até o limite de readahead
    while (downloaded < available() && downloaded - position < readahead) downloaded += seg;
    downloaded = Math.min(downloaded, available());

    // reprodução (anúncio simulado não avança o conteúdo)
    if (!paused && !inAd) {
      if (!stalled) {
        position += (DT / 1000) * video.playbackRate;
        if (position >= downloaded) { position = downloaded; stalled = true; stats.stalls++; vfire('waiting'); }
      } else if (downloaded - position >= 1) {
        stalled = false;
      }
    }
    if (!stalled && !paused && clock - lastTimeupdate >= 250) { lastTimeupdate = clock; vfire('timeupdate'); }

    if (heartbeat && clock - lastHeartbeat >= 30000) { lastHeartbeat = clock; sendSettings(); }
    for (const tm of timers) {
      if (tm.dead) continue;
      while (!tm.dead && tm.next <= clock) { tm.fn(); if (tm.repeat) tm.next += tm.ms; else tm.dead = true; }
    }

    if (inAd) stats.ratesDuringAd.add(video.playbackRate);
    else {
      stats.minRate = Math.min(stats.minRate, video.playbackRate);
      stats.maxRate = Math.max(stats.maxRate, video.playbackRate);
    }
    if (step % 20 === 0) stats.latency.push({ t, lat: wall() - position, rate: video.playbackRate });
  }
  const tail = stats.latency.filter((x) => x.t > seconds - 20).map((x) => x.lat);
  return {
    ...stats,
    initial: stats.latency[0].lat,
    maxAfter: (t0) => Math.max(...stats.latency.filter((x) => x.t > t0).map((x) => x.lat)),
    final: tail.reduce((a, b) => a + b, 0) / tail.length,
    maxLatency: Math.max(...stats.latency.map((x) => x.lat)),
    floating: player.children.some((c) => c.classList && c.classList.contains && c.className === '_ytab_live_chips'),
    finalRate: video.playbackRate,
  };
}

// ------------------------------------------------------------------ cenários

const out = [];
function scenario(name, fn) {
  try { const info = fn(); out.push(`  ✅ ${name}${info ? ` — ${info}` : ''}`); }
  catch (e) { out.push(`  ❌ ${name}\n     ${e.message.split('\n')[0]}`); process.exitCode = 1; }
}
const f1 = (n) => n.toFixed(1);

scenario('Automático, conexão boa: reduz o atraso sem travar e sem pular', () => {
  const r = simulate({ seconds: 240 });
  assert.equal(r.stalls, 0, 'travou');
  assert.equal(r.seekToLive, 0, 'pulou');
  assert.ok(r.final < r.initial - 5, `atraso ${f1(r.initial)} → ${f1(r.final)}`);
  assert.ok(r.maxRate <= 1.25 + 1e-9 && r.minRate >= 0.95 - 1e-9, `velocidade ${r.minRate}–${r.maxRate}`);
  return `${f1(r.initial)} s → ${f1(r.final)} s, velocidade ${r.minRate}–${r.maxRate}x`;
});

scenario('rede instável (trechos de 5 s chegando até 3 s atrasados): nenhum modo trava', () => {
  const out = [];
  for (const mode of ['auto', 'balanced', 'aggressive', 'extreme']) {
    let stalls = 0, final = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const r = simulate({ seconds: 600, jitter: 3, seed, mode });
      stalls += r.stalls; final += r.final / 3;
    }
    assert.equal(stalls, 0, `${mode}: ${stalls} travadas em 30 min`);
    out.push(`${mode} ${f1(final)} s`);
  }
  return out.join(' · ') + ' (sem extensão ~19 s)';
});

scenario('live de baixa latência (trechos de 2 s): Extremo chega mais perto que o Automático', () => {
  const opts = { seconds: 240, seg: 2, ingest: 2, readahead: 6, startLatency: 10 };
  const auto = simulate(opts);
  const ext = simulate({ ...opts, mode: 'extreme' });
  assert.equal(ext.stalls, 0, `${ext.stalls} travadas no Extremo`);
  assert.ok(ext.final <= auto.final, `extremo ${f1(ext.final)} vs automático ${f1(auto.final)}`);
  return `extremo ${f1(ext.final)} s · automático ${f1(auto.final)} s (sem extensão: 10 s)`;
});

scenario('Safari com pouco buffer: nunca deixa o atraso maior que sem a extensão', () => {
  const base = simulate({ seconds: 300, readahead: 3, startLatency: 9, extension: false });
  const r = simulate({ seconds: 300, readahead: 3, startLatency: 9 });
  assert.ok(r.maxLatency <= base.maxLatency + 1.05, `pior atraso ${f1(r.maxLatency)} s vs ${f1(base.maxLatency)} s sem a extensão`);
  assert.ok(r.final <= base.final + 1.05, `atraso final ${f1(r.final)} vs ${f1(base.final)}`);
  return `com ${f1(r.final)} s · sem ${f1(base.final)} s · velocidade mín. ${r.minRate}x`;
});

scenario('usuário volta a live para rever (DVR): não acelera nem puxa de volta', () => {
  const r = simulate({ seconds: 150, events: { dvrAt: 40 } });
  const after = r.latency.filter((x) => x.t > 45);
  assert.ok(after.every((x) => x.rate <= 1.0001), 'acelerou durante o DVR');
  assert.equal(r.seekToLive, 0, 'puxou de volta para o ao vivo');
  assert.ok(r.final > 60, `deveria continuar atrás (${f1(r.final)} s)`);
});

scenario('anúncio: o motor não mexe na velocidade (quem manda é o pulador)', () => {
  const r = simulate({ seconds: 120, events: { adFrom: 40, adTo: 70 } });
  assert.deepEqual([...r.ratesDuringAd], [16], `velocidades durante o anúncio: ${[...r.ratesDuringAd]}`);
});

scenario('atraso ≥ 30 s: salta para o ao vivo com intervalo (não 4x por segundo)', () => {
  const r = simulate({ seconds: 60, startLatency: 45, ignoreSeekToLive: true });
  assert.ok(r.seekToLive >= 1 && r.seekToLive <= 3, `${r.seekToLive} saltos em 60 s (o ZeroDelay original faria ~240)`);
  return `${r.seekToLive} tentativa(s) em 60 s`;
});

scenario('player ignora a velocidade pedida: para de insistir', () => {
  const r = simulate({ seconds: 120, ignoreRate: true });
  assert.ok(r.setRateCalls < 150, `${r.setRateCalls} pedidos em 120 s (o original faria ~480)`);
  return `${r.setRateCalls} pedidos em 120 s`;
});

scenario('extensão desligada/atualizada (sem sinal de vida): volta a 1x sozinho', () => {
  const r = simulate({ seconds: 240, heartbeat: false });
  const late = r.latency.filter((x) => x.t > 175);
  assert.ok(late.every((x) => x.rate === 1), 'continuou acelerando depois de órfão');
});

scenario('sem a área do selo AO VIVO: o controle funciona e os indicadores flutuam', () => {
  const r = simulate({ seconds: 240, badgeArea: false });
  assert.ok(r.final < r.initial - 5, `não reduziu (${f1(r.final)} s)`);
  assert.ok(r.floating, 'indicadores não foram para a caixa flutuante');
});

scenario('usuário escolhe 1,5x: o motor respeita', () => {
  const r = simulate({ seconds: 120, events: { userRateAt: 30 } });
  assert.equal(r.finalRate, 1.5);
});

scenario('anúncio no início deixa a live ~50 s atrás ("0.00s" no YouTube): salta para o ao vivo', () => {
  const r = simulate({ seconds: 120, events: { adFrom: 0, adTo: 30 } });
  assert.ok(r.seekToLive >= 1, 'não saltou (o ZeroDelay original lia 0 s de atraso e ficava atrás)');
  assert.ok(r.final < 25, `continuou atrás: ${f1(r.final)} s`);
  return `${r.seekToLive} salto(s), atraso final ${f1(r.final)} s`;
});

scenario('usuário pausa 25 s e volta: fica onde parou (não salta nem acelera)', () => {
  const r = simulate({ seconds: 150, events: { pauseAt: 40, pauseFor: 25 } });
  assert.equal(r.seekToLive, 0, 'saltou para o ao vivo');
  const after = r.latency.filter((x) => x.t > 66);
  assert.ok(after.every((x) => x.rate <= 1.0001), 'acelerou depois da pausa');
});

scenario('modo Desligado: não mexe em nada', () => {
  const r = simulate({ seconds: 120, mode: 'off' });
  assert.equal(r.maxRate, 1);
  assert.equal(r.seekToLive, 0);
});

console.log('Motor de atraso (engine.js + controlador do ZeroDelay) no player simulado:\n' + out.join('\n'));
