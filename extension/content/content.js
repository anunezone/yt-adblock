/*
 * YT AdBlock — content script do bloqueador (mundo isolado).
 *
 *  1. Esconde anúncios de página (banners, anúncios no feed, patrocinados...).
 *  2. Rede de segurança: se um anúncio de vídeo ainda assim começar, silencia e clica em
 *     "Pular"; se o anúncio toca numa fonte separada do conteúdo (o caso normal), também
 *     acelera e pula para o fim. Anúncio costurado no próprio vídeo/live (mesma fonte) só é
 *     silenciado — acelerar ou pular ali estragaria o conteúdo (numa live: vai e volta).
 *  3. Esconde o pop-up anti-bloqueador e retoma o vídeo.
 *  4. Conta os anúncios bloqueados e sincroniza o liga/desliga com o popup.
 * O redutor de atraso das lives fica em latency/ (bridge.js + engine.js).
 */
(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const STORAGE_FLAG = 'ytadblock:enabled';
  const isTop = window.top === window;

  let enabled = true;
  try { enabled = localStorage.getItem(STORAGE_FLAG) !== '0'; } catch {}

  // Plano B: se o navegador não rodou o script da página ("world": "MAIN" no manifest), ele
  // não deixou a marca no <html> — injeta via <script>.
  if (enabled && !document.documentElement?.hasAttribute('data-ytadblock')) {
    try {
      const s = document.createElement('script');
      s.src = api.runtime.getURL('content/inject.js');
      s.onload = () => s.remove();
      (document.head || document.documentElement).appendChild(s);
    } catch {}
  }

  // ------------------------------------------------------------------ CSS

  const HIDE_SELECTORS = [
    // Página inicial / busca / feed
    'ytd-ad-slot-renderer',
    'ytd-rich-item-renderer:has(> #content > ytd-ad-slot-renderer)',
    'ytd-rich-section-renderer:has(> #content > ytd-statement-banner-renderer)',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-sparkles-text-search-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytd-display-ad-renderer',
    'ytd-search-pyv-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-primetime-promo-renderer',
    '#masthead-ad',
    // Página do vídeo
    '#player-ads',
    'ytd-player-legacy-desktop-watch-ads-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-companion-slot-renderer',
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    '.ytp-ad-overlay-container',
    '.ytp-ad-overlay-slot',
    '.ytp-ad-image-overlay',
    '.ytp-featured-product',
    // Shorts
    'ytd-reel-video-renderer:has(ytd-ad-slot-renderer)',
    // YouTube mobile (m.youtube.com)
    'ytm-promoted-sparkles-web-renderer',
    'ytm-companion-ad-renderer',
    'ytm-promoted-video-renderer',
    'ad-slot-renderer',
    'ytm-rich-item-renderer:has(> ad-slot-renderer)',
    // Pop-up anti-bloqueador (o fundo escuro é escondido pela classe que o tick põe no <html>:
    // "body:has(...)" obrigaria o navegador a reavaliar a página inteira a cada mudança)
    'tp-yt-paper-dialog:has(> ytd-enforcement-message-view-model)',
    'ytd-enforcement-message-view-model',
    'html.ytab-enforcement tp-yt-iron-overlay-backdrop',
  ];

  const STYLE_ID = 'ytadblock-style';
  function applyStyle() {
    let style = document.getElementById(STYLE_ID);
    if (!enabled) { style?.remove(); return; }
    if (style) return;
    style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = HIDE_SELECTORS.map((s) => `${s}{display:none!important}`).join('\n');
    (document.head || document.documentElement).appendChild(style);
  }
  applyStyle();
  // Algumas navegações recriam o <head>; garante que o estilo continue lá.
  document.addEventListener('DOMContentLoaded', applyStyle, { once: true });

  // -------------------------------------------------------- contagem

  let pageCount = 0;
  function addBlocked(n) {
    if (!n || n < 0) return;
    pageCount += n;
    try { api.runtime.sendMessage({ type: 'ytadblock:blocked', count: n, pageCount }).catch?.(() => {}); } catch {}
  }
  document.addEventListener('ytadblock:blocked', (e) => {
    const n = Number(e.detail);
    addBlocked(Number.isFinite(n) && n > 0 ? n : 1);
  });

  // ------------------------------------------- pulador de anúncios

  const SKIP_BUTTONS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    '.videoAdUiSkipButton',
  ].join(',');

  const MAX_AD_SECONDS = 600;
  let adActive = false;
  let changed = null;        // o que o pulador mudou neste anúncio: { muted, rate, prevMuted, prevRate }
  let contentSrc = '';       // fonte do conteúdo (antes do anúncio), para reconhecer anúncio separado
  let handledPopup = null;
  const enforcement = document.getElementsByTagName('ytd-enforcement-message-view-model');

  function getPlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  /** Desfaz só o que o pulador mudou, e só se continuar como ele deixou. */
  function restoreAfterAd(video) {
    if (video && changed) {
      if (changed.muted && video.muted) { try { video.muted = changed.prevMuted; } catch {} }
      if (changed.rate && video.playbackRate === 16) { try { video.playbackRate = changed.prevRate; } catch {} }
    }
    adActive = false;
    changed = null;
  }

  function tick() {
    const player = getPlayer();
    const video = player && player.querySelector('video');
    if (!enabled) {
      if (adActive) restoreAfterAd(video);
      return;
    }
    const isAd = !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));

    if (isAd && video) {
      if (!adActive) {
        adActive = true;
        changed = { muted: false, rate: false, prevMuted: video.muted, prevRate: video.playbackRate };
        addBlocked(1);
      }
      if (!video.muted) { try { video.muted = true; changed.muted = true; } catch {} }
      // Anúncio numa fonte separada do conteúdo (e com duração de anúncio): acelera e pula para o
      // fim. Se a fonte é a mesma (anúncio costurado no vídeo ou na live), mexer na velocidade
      // ou na posição mexeria no próprio conteúdo — só silencia.
      const d = video.duration;
      // Antes de qualquer conteúdo (pre-roll) a fonte do conteúdo ainda é desconhecida: só
      // anúncios curtos contam como separados.
      const separate = contentSrc ? (!!video.currentSrc && video.currentSrc !== contentSrc) : d <= 120;
      if (separate && Number.isFinite(d) && d > 0 && d <= MAX_AD_SECONDS) {
        if (video.playbackRate < 16) { try { video.playbackRate = 16; changed.rate = true; } catch {} }
        if (video.currentTime < d - 0.25) { try { video.currentTime = d - 0.1; } catch {} }
      }
      player.querySelectorAll(SKIP_BUTTONS).forEach((b) => { try { b.click(); } catch {} });
    } else {
      if (adActive) restoreAfterAd(video);
      if (video && video.currentSrc) contentSrc = video.currentSrc;
    }

    // Pop-up anti-bloqueador: fica escondido pelo CSS; aqui só retomamos o vídeo uma vez.
    const popup = enforcement[0];
    document.documentElement.classList.toggle('ytab-enforcement', !!popup);
    if (popup && popup !== handledPopup) {
      handledPopup = popup;
      if (video && video.paused) video.play().catch(() => {});
    }
  }

  // Eventos de mídia não borbulham, mas passam pela fase de captura.
  for (const type of ['loadedmetadata', 'playing', 'timeupdate', 'durationchange']) {
    document.addEventListener(type, tick, true);
  }
  document.addEventListener('yt-navigate-finish', tick);
  setInterval(tick, 500);

  // --------------------------------------------------- liga / desliga

  function setEnabled(value) {
    enabled = !!value;
    try { localStorage.setItem(STORAGE_FLAG, enabled ? '1' : '0'); } catch {}
    applyStyle();
    if (!enabled) tick();   // desfaz um anúncio em andamento
  }

  // Limpa sobras de versões anteriores (o redutor antigo usava estas chaves na página).
  try { localStorage.removeItem('ytadblock:lowLatency'); localStorage.removeItem('ytadblock:latencyMode'); } catch {}

  try {
    api.storage.local.get({ enabled: true }).then((s) => {
      if (s.enabled !== enabled) setEnabled(s.enabled);
    });
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.enabled) setEnabled(changes.enabled.newValue);
    });
    api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'ytadblock:setEnabled') {
        setEnabled(msg.enabled);
        sendResponse({ ok: true });
      } else if (msg?.type === 'ytadblock:getStats' && isTop) {
        // Só o frame principal responde (o chat da live e outros iframes também têm este script).
        let version = null;
        try { version = api.runtime.getManifest().version; } catch {}
        const html = document.documentElement;
        const livePage = !!document.querySelector('#movie_player .ytp-time-display.ytp-live, #movie_player .ytp-live-badge');
        sendResponse({
          pageCount, enabled, version, livePage,
          pageScripts: { adblock: html.hasAttribute('data-ytadblock'), live: html.hasAttribute('data-ytadblock-live') },
        });
      }
      return undefined;
    });
  } catch {}
})();
