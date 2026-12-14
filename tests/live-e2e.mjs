// Teste de ponta a ponta do redutor de atraso: abre a mesma live duas vezes num Chrome isolado
// com a extensão — uma no modo Desligado e outra no modo escolhido — e compara o atraso medido
// pelo próprio YouTube (e o que o motor da extensão relata).
//
// Obs.: o Chrome sem janela (headless) deixa de receber a live após ~40 s, por isso cada
// medição padrão dura 35 s. Para medições longas use --visible (janela fora da tela).
//
//   node tests/live-e2e.mjs [urlDaLive] [auto|balanced|aggressive|extreme] [--visible] [--seconds=N]
import { launchChrome, sleep } from './lib/chrome.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}`));
const positional = args.filter((a) => !a.startsWith('--'));
const url = positional[0] || 'https://www.youtube.com/@LofiGirl/live';
const mode = ['auto', 'balanced', 'aggressive', 'extreme'].includes(positional[1]) ? positional[1] : 'auto';
const visible = !!flag('visible');
const SECONDS = Number((flag('seconds') || '').split('=')[1]) || (visible ? 120 : 35);

// Contadores de travadas/saltos, instalados antes de qualquer script do YouTube.
const preload = `(() => {
  window.__ytabTest = { waits: 0, seeks: 0 };
  setInterval(() => {
    const v = document.querySelector('#movie_player video');
    if (v && !v.__hooked) {
      v.__hooked = true;
      v.addEventListener('waiting', () => window.__ytabTest.waits++);
      v.addEventListener('seeking', () => window.__ytabTest.seeks++);
    }
  }, 250);
})()`;

const probe = `new Promise((resolve) => {
  const mp = document.getElementById('movie_player');
  const v = mp && mp.querySelector('video');
  if (!mp || !v || !mp.getStatsForNerds) return resolve({ ready: false });
  const s = mp.getStatsForNerds();
  const num = (x) => { const n = parseFloat(x); return isFinite(n) ? +n.toFixed(1) : null; };
  const T = window.__ytabTest || { seeks: 0, waits: 0 };
  const base = {
    live: !!(mp.getVideoData && mp.getVideoData().isLive),
    ad: mp.classList.contains('ad-showing'),
    latency: num(s.live_latency_secs),
    buffer: num(s.buffer_health_seconds),
    rate: +v.playbackRate.toFixed(2),
    paused: v.paused,
    seeks: T.seeks,
    waits: T.waits,
    engine: document.documentElement.hasAttribute('data-ytadblock-live'),
  };
  const done = (e) => {
    document.removeEventListener('_zd_diag_response', done);
    clearTimeout(timer);
    let d = null;
    try { d = e && JSON.parse(e.detail); } catch {}
    const c = d && d.controller || {};
    resolve({ ...base, ctl: d ? { applied: d.appliedRate, catching: !!c.catching_up, rebuilding: !!c.rebuilding, target: c.buffer_target, recovered: d.session && d.session.recoveredSec } : null });
  };
  const timer = setTimeout(done, 800);
  document.addEventListener('_zd_diag_response', done);
  document.dispatchEvent(new CustomEvent('_zd_diag_request'));
})`;

const chrome = await launchChrome({ headless: !visible });
try {
  // Troca de modo pelo armazenamento da extensão, exatamente como o popup faz.
  const popup = await chrome.open(`chrome-extension://${chrome.extensionId}/popup/popup.html`);
  await sleep(1000);
  const setMode = (name) => popup.eval(`chrome.storage.local.set(YTLatencySettings.presetWrites(${JSON.stringify(name)})).then(() => true)`);

  const results = {};
  for (const name of ['off', mode]) {
    await setMode(name);
    const tab = await chrome.open(url, { preload });
    const rows = [];
    for (let t = 5; t <= SECONDS; t += 5) {
      await sleep(5000);
      const r = await tab.eval(probe).catch((e) => ({ error: e.message }));
      rows.push(r);
      console.log(name.padEnd(10), String(t).padStart(4) + 's', JSON.stringify(r));
    }
    results[name] = rows;
    await tab.close();
  }

  // Amostras válidas: com atraso medido, sem anúncio e tocando (o Chrome automatizado para de
  // receber a live depois de um tempo e o player pausa com atraso 0). Cada aba entra na live
  // com um atraso diferente, então o que se compara é a variação dentro de cada medição.
  const valid = (rows) => rows.filter((r) => r.latency > 0 && !r.ad && !r.paused);
  const change = (rows) => {
    const v = valid(rows);
    return v.length >= 2 ? { from: v[0].latency, to: v.at(-1).latency, delta: v.at(-1).latency - v[0].latency } : null;
  };
  const off = change(results.off);
  const on = change(results[mode]);
  const lastOn = results[mode].at(-1) || {};
  const show = (c) => (c ? `${c.from.toFixed(1)} s → ${c.to.toFixed(1)} s (${c.delta >= 0 ? '+' : ''}${c.delta.toFixed(1)} s)` : 'sem amostras');
  console.log('\nResumo (atraso no começo → no fim de cada medição):');
  console.log(`  desligado:   ${show(off)}`);
  console.log(`  ${mode.padEnd(11)}: ${show(on)}   (travadas ${lastOn.waits ?? '?'}, saltos ${lastOn.seeks ?? '?'})`);
  if (!results[mode].some((r) => r.engine)) {
    console.error('FALHA: o motor de atraso não carregou na página.');
    process.exitCode = 1;
  } else if (on && off && on.delta > off.delta + 1.5) {
    console.error('FALHA: com a extensão o atraso cresceu mais que sem ela.');
    process.exitCode = 1;
  }
} catch (e) {
  console.error('ERRO:', e.message);
  process.exitCode = 1;
} finally {
  await chrome.close();
}
