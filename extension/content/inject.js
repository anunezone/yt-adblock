/*
 * YT AdBlock — script do "mundo principal" (MAIN world).
 *
 * Roda antes de qualquer script do YouTube e remove as instruções de anúncio
 * (adPlacements, adSlots, playerAds...) das respostas do player. Sem essas
 * instruções o player simplesmente não agenda os anúncios de vídeo.
 *
 * Pontos interceptados:
 *   - window.ytInitialPlayerResponse  (primeiro carregamento da página)
 *   - JSON.parse                      (embeds e respostas em texto)
 *   - fetch / XMLHttpRequest          (navegação interna: /youtubei/v1/player, /next, Shorts...)
 */
(() => {
  'use strict';

  // Se o navegador rodar este arquivo no mundo isolado (ignorando "world": "MAIN"), não faz
  // nada aqui: o content.js percebe a falta da marca e injeta de novo no mundo da página.
  try { const ext = globalThis.browser || globalThis.chrome; if (ext && ext.runtime && ext.runtime.id) return; } catch {}

  const FLAG = '__ytAdBlockInjected';
  if (window[FLAG]) return;
  try { Object.defineProperty(window, FLAG, { value: true }); } catch { return; }

  let enabled = true;
  try { enabled = localStorage.getItem('ytadblock:enabled') !== '0'; } catch {}
  try { document.documentElement.setAttribute('data-ytadblock', enabled ? 'on' : 'off'); } catch {}
  if (!enabled) return;

  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds'];
  const QUICK_TEST = /"(?:adPlacements|adSlots|playerAds|enforcementMessageViewModel|isAd)"/;
  // (âncora em ?/# ou fim: não pega /youtubei/v1/player/heartbeat, chamado repetidamente nas lives)
  const API_URL = /\/youtubei\/v1\/(?:player|next|get_watch|reel\/reel_item_watch|reel\/reel_watch_sequence)(?:[?#]|$)|\/watch\?.*\bpbj=|\/(?:youtubei\/v1\/)?playlist\?/;
  const MAX_DEPTH = 4;

  const nativeParse = JSON.parse;
  const nativeStringify = JSON.stringify;

  // ---------------------------------------------------------------- limpeza

  function isShortsAd(entry) {
    const cmd = entry && entry.command;
    return !!(cmd && cmd.reelWatchEndpoint && cmd.reelWatchEndpoint.adClientParams &&
      cmd.reelWatchEndpoint.adClientParams.isAd);
  }

  /**
   * Remove dados de anúncio de `obj` (recursivo, profundidade limitada).
   * Retorna quantas respostas com anúncio foram limpas (+ anúncios de Shorts removidos).
   *
   * Só remove quando o valor é um array: o YouTube também faz JSON.parse de
   * "máscaras de campos" como {"adPlacements":true}, que devem ficar intactas.
   */
  let mutated = false;   // strip() mexeu em algo (mesmo sem anúncio para contar)

  function strip(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return 0;
    let removed = 0;

    if (Array.isArray(obj)) {
      for (const item of obj) removed += strip(item, depth + 1);
      return removed;
    }

    let hadAds = false;
    for (const key of AD_KEYS) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && Array.isArray(obj[key])) {
        hadAds = hadAds || obj[key].length > 0;
        delete obj[key];
        mutated = true;
      }
    }
    if (hadAds) removed++;

    // Pop-up "Bloqueadores de anúncios não são permitidos no YouTube"
    const mr = obj.auxiliaryUi && obj.auxiliaryUi.messageRenderers;
    if (mr && mr.enforcementMessageViewModel && typeof mr.enforcementMessageViewModel === 'object') {
      delete mr.enforcementMessageViewModel;
      mutated = true;
    }

    // Anúncios entre Shorts
    if (Array.isArray(obj.entries)) {
      const before = obj.entries.length;
      obj.entries = obj.entries.filter((e) => !isShortsAd(e));
      removed += before - obj.entries.length;
      if (obj.entries.length !== before) mutated = true;
    }

    for (const key in obj) {
      const v = obj[key];
      if (v && typeof v === 'object') removed += strip(v, depth + 1);
    }
    return removed;
  }

  function report(count) {
    if (count > 0) {
      try { document.dispatchEvent(new CustomEvent('ytadblock:blocked', { detail: count })); } catch {}
    }
  }

  function clean(obj) {
    try {
      const n = strip(obj);
      report(n);
      return n;
    } catch { return 0; }
  }

  /** Limpa um corpo JSON em texto. Retorna o texto original se nada mudou. */
  function cleanText(text) {
    if (typeof text !== 'string' || !QUICK_TEST.test(text)) return text;
    let prefix = '';
    let body = text;
    if (body.startsWith(")]}'")) {
      const nl = body.indexOf('\n');
      prefix = body.slice(0, nl + 1);
      body = body.slice(nl + 1);
    }
    try {
      const data = nativeParse(body);
      mutated = false;
      clean(data);
      if (!mutated) return text;
      return prefix + nativeStringify(data);
    } catch { return text; }
  }

  // ---------------------------------------------------- variáveis globais

  function trapGlobal(name) {
    let value = window[name];
    if (value) clean(value);
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set: (v) => { if (v && typeof v === 'object') clean(v); value = v; },
      });
    } catch {}
  }
  trapGlobal('ytInitialPlayerResponse');

  // ----------------------------------------------- disfarce das interceptações
  // Funções embrulhadas em Proxy se denunciam no toString (no Safari aparece algo como
  // "function ProxyObject()"). Aqui cada embrulho responde com o texto da função original,
  // e o próprio toString também parece nativo.
  const nativeToString = Function.prototype.toString;
  const originals = new WeakMap();   // embrulho → função original
  const disguise = (wrapper, original) => { originals.set(wrapper, original); return wrapper; };
  try {
    Function.prototype.toString = disguise(new Proxy(nativeToString, {
      apply(target, thisArg, args) {
        return Reflect.apply(target, originals.has(thisArg) ? originals.get(thisArg) : thisArg, args);
      },
    }), nativeToString);
  } catch {}

  // ------------------------------------------------------------ JSON.parse

  JSON.parse = new Proxy(nativeParse, {
    apply(target, thisArg, args) {
      const result = Reflect.apply(target, thisArg, args);
      if (result && typeof result === 'object' && typeof args[0] === 'string' && QUICK_TEST.test(args[0])) {
        clean(result);
      }
      return result;
    },
  });
  disguise(JSON.parse, nativeParse);

  // ----------------------------------------------------------------- fetch

  function urlOf(input) {
    try {
      if (typeof input === 'string') return input;
      if (input instanceof Request) return input.url;
      return String((input && input.url) || input);
    } catch { return ''; }
  }

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = new Proxy(nativeFetch, {
      apply(target, thisArg, args) {
        const promise = Reflect.apply(target, thisArg, args);
        if (!API_URL.test(urlOf(args[0]))) return promise;
        return promise.then(async (res) => {
          try {
            if (!res.ok || res.bodyUsed) return res;
            const text = await res.clone().text();
            const cleaned = cleanText(text);
            if (cleaned === text) return res;
            const headers = new Headers(res.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            const out = new Response(cleaned, { status: res.status, statusText: res.statusText, headers });
            for (const prop of ['url', 'type', 'redirected']) {
              try { Object.defineProperty(out, prop, { value: res[prop] }); } catch {}
            }
            return out;
          } catch { return res; }
        });
      },
    });
    disguise(window.fetch, nativeFetch);
  }

  // -------------------------------------------------------- XMLHttpRequest

  const XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    const textDesc = Object.getOwnPropertyDescriptor(XHR, 'responseText');
    const respDesc = Object.getOwnPropertyDescriptor(XHR, 'response');
    const patched = new WeakSet();

    const patch = (xhr) => {
      if (patched.has(xhr) || !textDesc || !respDesc) return;
      patched.add(xhr);
      let src, out;
      const cached = (t) => { if (t !== src) { src = t; out = cleanText(t); } return out; };
      Object.defineProperty(xhr, 'responseText', {
        configurable: true,
        get() {
          const t = textDesc.get.call(this);
          return this.readyState === 4 ? cached(t) : t;
        },
      });
      Object.defineProperty(xhr, 'response', {
        configurable: true,
        get() {
          const r = respDesc.get.call(this);
          if (this.readyState !== 4) return r;
          if (typeof r === 'string') return cached(r);
          if (r && typeof r === 'object' && this.responseType === 'json') clean(r);
          return r;
        },
      });
    };

    const nativeOpen = XHR.open;
    XHR.open = disguise(new Proxy(nativeOpen, {
      apply(target, xhr, args) {
        try { if (API_URL.test(String(args[1]))) patch(xhr); } catch {}
        return Reflect.apply(target, xhr, args);
      },
    }), nativeOpen);
  }
})();
