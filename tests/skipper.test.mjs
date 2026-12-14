// Testa o pulador de anúncios do content.js:
//  - anúncio numa fonte separada do conteúdo: silencia, acelera e pula para o fim;
//  - anúncio costurado no próprio vídeo/live (mesma fonte): só silencia;
//  - pre-roll (conteúdo ainda desconhecido): só anúncios curtos contam como separados;
//  - ao terminar, desfaz só o que ele mudou; desligar no meio do anúncio também desfaz.
//
//   node tests/skipper.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const SRC = readFileSync(new URL('../extension/content/content.js', import.meta.url), 'utf8');

function setup() {
  const intervals = [];
  const storageListeners = [];
  const video = { muted: false, playbackRate: 1, currentTime: 0, duration: 600, currentSrc: '', paused: false, play: async () => {} };
  const classes = new Set(['html5-video-player']);
  const player = {
    classList: { contains: (c) => classes.has(c) },
    querySelector: (sel) => (sel === 'video' ? video : null),
    querySelectorAll: () => [],
  };
  const noop = () => {};
  const ctx = {
    console, Number, Math, JSON, Object, Set, WeakSet, Promise,
    setInterval: (fn) => intervals.push(fn),
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    chrome: {
      runtime: { id: 'x', getURL: (p) => p, sendMessage: () => Promise.resolve(), onMessage: { addListener: noop }, getManifest: () => ({ version: 'x' }) },
      storage: { local: { get: () => Promise.resolve({ enabled: true }) }, onChanged: { addListener: (fn) => storageListeners.push(fn) } },
    },
    document: {
      documentElement: { hasAttribute: () => true, appendChild: noop, classList: { toggle: noop } },
      head: { appendChild: noop },
      getElementById: (id) => (id === 'movie_player' ? player : null),
      getElementsByTagName: () => [],
      querySelector: () => null,
      createElement: () => ({ style: {}, remove: noop }),
      addEventListener: noop,
      dispatchEvent: noop,
    },
  };
  ctx.window = ctx;
  ctx.top = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const tick = () => intervals.forEach((fn) => fn());
  return {
    video, tick,
    ad: (on) => (on ? classes.add('ad-showing') : classes.delete('ad-showing')),
    disable: () => storageListeners.forEach((fn) => fn({ enabled: { newValue: false } }, 'local')),
  };
}

// 1. anúncio numa fonte separada (o conteúdo já tinha tocado com outra fonte)
{
  const t = setup();
  t.video.currentSrc = 'blob:conteudo'; t.video.duration = 1800; t.video.currentTime = 100;
  t.tick();                                                  // conteúdo tocando
  t.ad(true); t.video.currentSrc = 'blob:anuncio'; t.video.duration = 30; t.video.currentTime = 2;
  t.tick();
  assert.equal(t.video.muted, true);
  assert.equal(t.video.playbackRate, 16, 'anúncio separado: acelera');
  assert.ok(Math.abs(t.video.currentTime - 29.9) < 1e-9, 'anúncio separado: pula para o fim');
  t.ad(false); t.video.currentSrc = 'blob:conteudo';
  t.tick();
  assert.equal(t.video.muted, false, 'som de volta');
  assert.equal(t.video.playbackRate, 1, 'velocidade de volta');
}

// 2. anúncio costurado numa live (mesma fonte, duração da transmissão)
{
  const t = setup();
  t.video.currentSrc = 'blob:live'; t.video.duration = 50400; t.video.currentTime = 47000;
  t.tick();
  t.ad(true);
  t.tick();
  assert.equal(t.video.muted, true, 'live: silencia');
  assert.equal(t.video.playbackRate, 1, 'live: NÃO acelera');
  assert.equal(t.video.currentTime, 47000, 'live: NÃO pula');
}

// 3. anúncio costurado num vídeo curto (mesma fonte, 8 min): também só silencia
{
  const t = setup();
  t.video.currentSrc = 'blob:video'; t.video.duration = 480; t.video.currentTime = 10;
  t.tick();
  t.ad(true);
  t.tick();
  assert.equal(t.video.playbackRate, 1);
  assert.equal(t.video.currentTime, 10, 'não pula o vídeo inteiro');
}

// 4. pre-roll: conteúdo ainda desconhecido — curto conta como separado, longo não
{
  const t = setup();
  t.ad(true); t.video.currentSrc = 'blob:anuncio'; t.video.duration = 20; t.video.currentTime = 1;
  t.tick();
  assert.equal(t.video.playbackRate, 16, 'pre-roll curto: acelera');
  const u = setup();
  u.ad(true); u.video.currentSrc = 'blob:x'; u.video.duration = 900; u.video.currentTime = 1;
  u.tick();
  assert.equal(u.video.playbackRate, 1, 'pre-roll longo (pode ser o próprio vídeo): não acelera');
}

// 5. a pessoa mudou a velocidade durante o anúncio: o pulador não sobrescreve depois
{
  const t = setup();
  t.video.currentSrc = 'blob:conteudo'; t.tick();
  t.ad(true); t.video.currentSrc = 'blob:anuncio'; t.video.duration = 30; t.video.currentTime = 2;
  t.tick();
  t.video.playbackRate = 1.5;                                // mudou no meio
  t.ad(false); t.video.currentSrc = 'blob:conteudo';
  t.tick();
  assert.equal(t.video.playbackRate, 1.5, 'mantém a escolha da pessoa');
}

// 6. desligar o bloqueador no meio do anúncio desfaz silêncio e velocidade
{
  const t = setup();
  t.video.currentSrc = 'blob:conteudo'; t.tick();
  t.ad(true); t.video.currentSrc = 'blob:anuncio'; t.video.duration = 30; t.video.currentTime = 2;
  t.tick();
  t.disable();
  assert.equal(t.video.muted, false);
  assert.equal(t.video.playbackRate, 1);
}

console.log('✅ pulador: separa anúncio de conteúdo, não mexe em live/vídeo costurado e só desfaz o que mudou');
