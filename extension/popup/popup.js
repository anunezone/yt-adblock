const api = globalThis.browser || globalThis.chrome;
const S = globalThis.YTLatencySettings;

const $ = (id) => document.getElementById(id);
const YT_URL = /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtube-nocookie\.com)\//i;
const YT_ORIGINS = ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'];
const VERSION = (() => { try { return api.runtime.getManifest().version; } catch { return ''; } })();
const STALL_HINT_MS = 10 * 60 * 1000;

const fmt1 = (n) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt2 = (n) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let lastDiag = null;      // último diagnóstico do motor (para copiar sem esperar)
let lastStats = null;     // última resposta do bloqueador na aba

async function activeTab() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function hasYouTubeAccess() {
  try { return await api.permissions.contains({ origins: ['*://www.youtube.com/*'] }); } catch { return true; }
}

/** Mensagem para a aba com prazo (o motor só responde no frame que tem a live). */
function ask(tabId, msg, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    try {
      Promise.resolve(api.tabs.sendMessage(tabId, msg))
        .then((r) => { clearTimeout(timer); resolve(r || null); })
        .catch(() => { clearTimeout(timer); resolve(null); });
    } catch { clearTimeout(timer); resolve(null); }
  });
}

// ------------------------------------------------------------- bloqueador

function renderStatus(enabled) {
  $('enabled').checked = enabled;
  $('status').textContent = enabled ? 'Protegendo o YouTube' : 'Bloqueio de anúncios desligado';
  $('status').classList.toggle('on', enabled);
}

$('enabled').addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  renderStatus(enabled);
  await api.storage.local.set({ enabled });
  const tab = await activeTab();
  if (tab && YT_URL.test(tab.url || '')) {
    try { await api.tabs.sendMessage(tab.id, { type: 'ytadblock:setEnabled', enabled }); } catch {}
    $('hint').textContent = 'Recarregando a aba…';
    await api.tabs.reload(tab.id);
    setTimeout(() => window.close(), 400);
  } else {
    $('hint').textContent = 'Vale para as próximas abas do YouTube que você abrir.';
  }
});

$('grant').addEventListener('click', async () => {
  // permissions.request precisa ser chamado direto no clique (gesto do usuário).
  let granted = false;
  try { granted = await api.permissions.request({ origins: YT_ORIGINS }); } catch {}
  if (!granted) {
    $('hint').textContent = 'Permissão não concedida. Você também pode liberar em Safari ▸ Ajustes ▸ Extensões ▸ YT AdBlock ▸ Editar sites.';
    return;
  }
  const tab = await activeTab();
  if (tab && (YT_URL.test(tab.url || '') || !tab.url)) await api.tabs.reload(tab.id);
  window.close();
});

$('reload-tab').addEventListener('click', async () => {
  const tab = await activeTab();
  if (tab) await api.tabs.reload(tab.id);
  window.close();
});

// ------------------------------------------------------------- modos de atraso

const modeButtons = {};
for (const name of S.modeOrder) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mode';
  b.setAttribute('role', 'radio');
  b.textContent = S.modeMeta[name].title;
  b.addEventListener('click', async () => {
    await api.storage.local.set(S.presetWrites(name));
    if (name !== 'personalizado') await api.storage.local.remove('lat_stallHint');
    refresh();
  });
  modeButtons[name] = b;
  $('modes').appendChild(b);
}

function renderModes(data) {
  const mode = S.deriveMode(data);
  const r = S.resolve(data);
  for (const [name, b] of Object.entries(modeButtons)) b.setAttribute('aria-checked', String(name === mode));
  $('mode-desc').textContent = mode === 'custom' ? 'Configuração personalizada.' : S.modeMeta[mode].desc;
  $('band').hidden = mode !== 'personalizado';
  if (document.activeElement !== $('band-slider')) $('band-slider').value = String(r.centerBuffer);
  $('band-value').textContent = `${fmt1(r.centerBuffer)} s`;
  for (const input of document.querySelectorAll('.indicators input[data-key]')) input.checked = !!r[input.dataset.key];
  return mode;
}

let bandTimer = null;
$('band-slider').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('band-value').textContent = `${fmt1(v)} s`;
  clearTimeout(bandTimer);   // grava só quando para de arrastar (cada gravação reinicia o controle nas abas)
  bandTimer = setTimeout(() => api.storage.local.set(S.writesFor({ centerBuffer: v })), 300);
});

for (const input of document.querySelectorAll('.indicators input[data-key]')) {
  input.addEventListener('change', (e) => api.storage.local.set(S.writesFor({ [e.target.dataset.key]: e.target.checked })));
}

$('stall-accept').addEventListener('click', async () => {
  await api.storage.local.set(S.presetWrites('auto'));
  await api.storage.local.remove('lat_stallHint');
  refresh();
});

// ------------------------------------------------------------- leitura da live

function renderLive(diag, mode, bufferTarget) {
  const panel = $('live-panel');
  const info = $('live-info');
  const status = $('live-status');
  const last = diag && diag.samples && diag.samples[diag.samples.length - 1];
  if (!last) {
    panel.hidden = true;
    if (mode === 'off') info.textContent = 'Redução de atraso desligada.';
    else if (lastStats && lastStats.livePage && lastStats.pageScripts && !lastStats.pageScripts.live) {
      info.textContent = 'O navegador não deixou o redutor rodar nesta aba. Recarregue a aba (⌘R).';
    } else if (lastStats && lastStats.livePage) info.textContent = 'Medindo a live…';
    else info.textContent = 'Abra uma live para ver o atraso.';
    return;
  }
  info.textContent = '';
  panel.hidden = false;
  const [, latency, buffer, rate] = last;
  $('live-latency').textContent = latency != null ? `${fmt1(latency)} s` : '–';
  $('live-buffer').textContent = buffer != null ? `${fmt1(buffer)} s` : '–';
  $('live-buffer').classList.toggle('bad', buffer != null && buffer < 2.5);
  $('live-rate').textContent = rate != null ? `${fmt2(rate)}x` : '–';
  $('live-rate').classList.toggle('good', rate != null && rate > 1.001);

  const c = diag.controller || {};
  const s = diag.session || {};
  let text;
  let warn = false;
  if (diag.degraded) { text = 'O YouTube mudou algo no player — redução pausada até a próxima live.'; warn = true; }
  else if (mode === 'off') text = 'Redução desligada: o YouTube decide o atraso.';
  else if (diag.yieldedToUser) { text = 'Você escolheu outra velocidade — a extensão não mexe até voltar a 1x.'; warn = true; }
  else if (diag.userDvr) text = 'Você voltou ou pausou a live — a extensão espera você voltar ao ao vivo (botão abaixo).';
  else if (c.catching_up) text = 'Alcançando o ao vivo.';
  else if (c.rebuilding || (rate != null && rate < 0.999)) { text = 'Recompondo o buffer para não travar.'; warn = true; }
  else text = 'Estável perto do ao vivo.';
  const parts = [];
  if (s.recoveredSec > 0) parts.push(`${fmt1(s.recoveredSec)} s recuperados nesta live`);
  if (s.stalls) parts.push(`${s.stalls} travada${s.stalls === 1 ? '' : 's'}`);
  // A extensão nunca guarda menos que um trecho da live (senão cada trecho atrasado trava).
  if (diag.minCushion > 0 && ['balanced', 'aggressive', 'extreme'].includes(mode) && diag.minCushion > bufferTarget) {
    parts.push(`esta live chega em trechos de ${fmt1(diag.minCushion)} s, então o buffer mínimo é ${fmt1(diag.minCushion)} s`);
  }
  status.textContent = parts.length ? `${text} ${parts.join(' · ')}.` : text;
  status.classList.toggle('warn', warn);
}

$('go-live').addEventListener('click', async () => {
  const tab = await activeTab();
  if (tab) ask(tab.id, { type: 'go-live' }, 300);
});

$('copy-diag').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  // O diagnóstico já foi buscado (a cada 2 s): o Safari só deixa copiar dentro do próprio
  // clique, sem esperar outra resposta da aba antes.
  const text = JSON.stringify({
    app: 'YT AdBlock', version: VERSION, ua: navigator.userAgent,
    mode: lastMode, page: lastStats, engine: lastDiag,
  }, null, 1);
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try { ok = document.execCommand('copy'); } catch {}
    area.remove();
  }
  button.textContent = ok ? 'Copiado!' : 'Não deu para copiar';
  setTimeout(() => { button.textContent = 'Copiar diagnóstico'; }, 1500);
});

// ------------------------------------------------------------- atualização

let lastMode = null;

async function refresh() {
  const data = await api.storage.local.get(['enabled', 'totalBlocked', 'lat_stallHint', ...S.KEYS]);
  const enabled = data.enabled !== false;
  renderStatus(enabled);
  $('total-count').textContent = (data.totalBlocked || 0).toLocaleString('pt-BR');
  const mode = renderModes(data);
  lastMode = mode;
  $('stall-hint').hidden = !(data.lat_stallHint && Date.now() - data.lat_stallHint < STALL_HINT_MS &&
    ['aggressive', 'extreme', 'personalizado'].includes(mode));

  const tab = await activeTab();
  const stats = tab ? await ask(tab.id, { type: 'ytadblock:getStats' }, 800) : null;
  lastStats = stats;
  lastDiag = tab ? await ask(tab.id, { type: 'zd-diagnostics' }, 1200) : null;
  renderLive(lastDiag, mode, S.resolve(data).bufferTarget);

  $('outdated').hidden = !(stats && stats.version !== VERSION);
  if (stats) {
    $('access').hidden = true;
    $('page-count').textContent = String(stats.pageCount ?? 0);
    $('hint').textContent = stats.enabled && stats.pageScripts && !stats.pageScripts.adblock
      ? 'O bloqueio principal não rodou nesta aba; só o plano B está ativo. Recarregue a aba (⌘R).'
      : '';
    return;
  }
  $('page-count').textContent = '–';
  const onYouTube = YT_URL.test(tab?.url || '');
  // Sem permissão o Safari esconde a URL da aba, então tab.url vazio também conta.
  if ((onYouTube || !tab?.url) && !(await hasYouTubeAccess())) {
    $('access').hidden = false;
    $('status').textContent = 'Sem permissão no YouTube';
    $('status').classList.remove('on');
    $('hint').textContent = '';
  } else {
    $('access').hidden = true;
    $('hint').textContent = onYouTube ? 'Recarregue a aba para ativar a extensão nela.' : '';
  }
}

$('version').textContent = VERSION ? `v${VERSION}` : '';
refresh();
setInterval(refresh, 2000);
