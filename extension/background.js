/* YT AdBlock — background (service worker). */
const api = globalThis.browser || globalThis.chrome;

// Configurações do redutor de atraso (chaves "lat_*", modos, migração da opção antiga).
try { importScripts('latency/settings.js'); } catch (e) { console.warn('[YT AdBlock] settings.js:', e); }
const LS = globalThis.YTLatencySettings;

const DEFAULTS = { enabled: true, totalBlocked: 0 };

async function applyRuleset(enabled) {
  try {
    await api.declarativeNetRequest.updateEnabledRulesets(
      enabled ? { enableRulesetIds: ['ads'] } : { disableRulesetIds: ['ads'] }
    );
  } catch (e) {
    console.warn('[YT AdBlock] updateEnabledRulesets falhou:', e);
  }
}

async function init() {
  // Grava só os padrões que ainda não existem — nunca sobrescreve uma escolha do usuário
  // (ler tudo e regravar podia desfazer uma mudança feita no mesmo instante).
  const current = await api.storage.local.get(null);
  const missing = {};
  for (const [key, value] of Object.entries(DEFAULTS)) if (!(key in current)) missing[key] = value;
  if (Object.keys(missing).length) await api.storage.local.set(missing);
  // Versões anteriores: "lowLatency" (liga/desliga do redutor antigo) vira um modo do motor novo.
  if (LS) {
    const { set, remove } = LS.migrate(current);
    if (Object.keys(set).length) await api.storage.local.set(set);
    if (remove.length) await api.storage.local.remove(remove);
  }
  await applyRuleset('enabled' in current ? current.enabled : DEFAULTS.enabled);
}

api.runtime.onInstalled.addListener(init);
api.runtime.onStartup?.addListener(init);

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) applyRuleset(changes.enabled.newValue);
});

// ---------------------------------------------------------------- ícone da barra
// Mostra a contagem de anúncios bloqueados na aba; se o indicador de atraso estiver ligado
// (opção "Atraso no ícone da barra") e a aba tiver uma live, mostra o atraso no lugar.
const blockedText = new Map();   // tabId → contagem
const latencyText = new Map();   // tabId → atraso ("12s")

function paintBadge(tabId) {
  const latency = latencyText.get(tabId);
  const blocked = blockedText.get(tabId) || '';
  try {
    if (latency) {
      api.action.setBadgeBackgroundColor?.({ tabId, color: '#424242' });
      api.action.setBadgeText({ tabId, text: latency });
    } else {
      api.action.setBadgeBackgroundColor?.({ tabId, color: '#D93025' });
      api.action.setBadgeText({ tabId, text: blocked });
    }
  } catch {}
}
api.tabs?.onRemoved?.addListener((tabId) => { blockedText.delete(tabId); latencyText.delete(tabId); });

// Incrementos serializados para não perder contagens com mensagens simultâneas.
let queue = Promise.resolve();
function addToTotal(n) {
  queue = queue.then(async () => {
    const { totalBlocked } = await api.storage.local.get({ totalBlocked: 0 });
    await api.storage.local.set({ totalBlocked: totalBlocked + n });
  }).catch(() => {});
  return queue;
}

api.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender?.tab?.id;
  if (msg?.type === 'ytadblock:blocked') {
    const n = Math.max(0, Math.floor(Number(msg.count) || 0));
    if (n) addToTotal(n);
    if (tabId != null && msg.pageCount) {
      blockedText.set(tabId, String(Math.min(msg.pageCount, 999)));
      paintBadge(tabId);
    }
  } else if (msg?.type === 'zd-badge' && tabId != null) {
    const text = typeof msg.text === 'string' ? msg.text.slice(0, 4) : '';
    if (text) latencyText.set(tabId, text); else latencyText.delete(tabId);
    paintBadge(tabId);
  } else if (msg?.type === 'ytadblock:diag') {
    // Diagnóstico da live: no Safari vai para o app nativo (SafariWebExtensionHandler), que grava
    // em diagnostics.jsonl na pasta do app. O build do Safari acrescenta a permissão
    // nativeMessaging; em outros navegadores sendNativeMessage não existe e nada acontece.
    try {
      const p = api.runtime.sendNativeMessage?.('local.ytadblock', { ...msg.data, version: api.runtime.getManifest().version });
      p?.catch?.(() => {});
    } catch {}
  }
});
