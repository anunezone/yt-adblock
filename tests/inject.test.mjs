// Testa extension/content/inject.js num ambiente simulado (node >= 18).
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const src = readFileSync(new URL('../extension/content/inject.js', import.meta.url), 'utf8');

const events = [];
const player = () => ({
  videoDetails: { videoId: 'abc' },
  adPlacements: [{ adPlacementRenderer: {} }, { adPlacementRenderer: {} }],
  playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
  adSlots: [{}, {}],
  auxiliaryUi: { messageRenderers: { enforcementMessageViewModel: { x: 1 }, other: 1 } },
});
const shorts = () => ({ entries: [
  { command: { reelWatchEndpoint: { videoId: 'a' } } },
  { command: { reelWatchEndpoint: { adClientParams: { isAd: true } } } },
  { command: { reelWatchEndpoint: { videoId: 'b' } } },
] });

const fetchLog = [];
const popupOnly = () => ({ x: 1, auxiliaryUi: { messageRenderers: { enforcementMessageViewModel: { a: 1 }, other: 1 } } });

// XMLHttpRequest falso: o corpo depende da URL, como o fetch abaixo.
const xhrBodies = (url) => (url.includes('/player') ? JSON.stringify(player()) : JSON.stringify({ ok: 1 }));
class FakeXHR {
  open(_method, url) { this._url = url; this.readyState = 1; this.responseType = ''; }
  send() { this.readyState = 4; this._body = xhrBodies(this._url); }
  get responseText() {
    if (this.responseType && this.responseType !== 'text') throw new Error('InvalidStateError');
    return this._body;
  }
  get response() { return this.responseType === 'json' ? JSON.parse(this._body) : this._body; }
}

const ctx = {
  console, Headers, Response, Request, Promise, Proxy, Reflect, Object, JSON: { parse: JSON.parse, stringify: JSON.stringify },
  CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
  localStorage: { getItem: () => null },
  document: {
    documentElement: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } },
    dispatchEvent: (e) => events.push(e.detail),
  },
  fetch: async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchLog.push(url);
    if (url.includes('/player')) return new Response(JSON.stringify(player()), { headers: { 'content-type': 'application/json' } });
    if (url.includes('/reel/')) return new Response(JSON.stringify(shorts()));
    if (url.includes('pbj=')) return new Response(")]}'\n" + JSON.stringify([{ playerResponse: player() }]));
    if (url.includes('/next')) return new Response(JSON.stringify(popupOnly()));
    return new Response(JSON.stringify(player()));
  },
};
ctx.XMLHttpRequest = FakeXHR;
ctx.window = ctx;
const originalFetchSource = ctx.fetch.toString();
vm.createContext(ctx);
vm.runInContext(src, ctx);

const run = (code) => vm.runInContext(code, ctx);

// 1. marca o documento
assert.equal(ctx.document.documentElement.attrs['data-ytadblock'], 'on');

// 2. ytInitialPlayerResponse via "var" como o YouTube faz
run(`var ytInitialPlayerResponse = ${JSON.stringify(player())};`);
const ipr = run('ytInitialPlayerResponse');
assert.equal(ipr.adPlacements, undefined);
assert.equal(ipr.playerAds, undefined);
assert.equal(ipr.adSlots, undefined);
assert.equal(ipr.auxiliaryUi.messageRenderers.enforcementMessageViewModel, undefined);
assert.equal(ipr.auxiliaryUi.messageRenderers.other, 1);
assert.equal(ipr.videoDetails.videoId, 'abc');
assert.equal(events.at(-1), 1, 'conta 1 resposta limpa');

// 3. JSON.parse (embeds)
const parsed = run(`JSON.parse(${JSON.stringify(JSON.stringify({ embedded: { playerResponse: player() } }))})`);
assert.equal(parsed.embedded.playerResponse.adPlacements, undefined);
assert.match(run('Function.prototype.toString.call(JSON.parse)'), /native code/);

// "máscara de campos" do YouTube ({"adPlacements":true}) fica intacta e não conta
const evBefore = events.length;
const mask = run(`JSON.parse('{"adPlacements":true,"playerAds":true,"playerResponse":{"adPlacements":true,"adSlots":true}}')`);
assert.equal(mask.adPlacements, true);
assert.equal(mask.playerResponse.adSlots, true);
assert.equal(events.length, evBefore, 'máscara não gera contagem');

// JSON.parse sem anúncios não é tocado
const plain = run(`JSON.parse('{"a":1,"adPlacementsX":2}')`);
assert.deepEqual({ ...plain }, { a: 1, adPlacementsX: 2 });

// 4. fetch do player
const data = await run(`fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false').then(r => r.json())`);
assert.equal(data.adPlacements, undefined);
assert.equal(data.videoDetails.videoId, 'abc');

// fetch com objeto Request
const data2 = await run(`fetch(new Request('https://www.youtube.com/youtubei/v1/player')).then(r => r.json())`);
assert.equal(data2.playerAds, undefined);

// 5. Shorts
const reel = await run(`fetch('https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence').then(r => r.json())`);
assert.equal(reel.entries.length, 2);
assert.ok(reel.entries.every((e) => !e.command.reelWatchEndpoint.adClientParams));

// 6. resposta com prefixo )]}' e array
const pbjText = await run(`fetch('https://www.youtube.com/watch?v=x&pbj=1').then(r => r.text())`);
assert.ok(pbjText.startsWith(")]}'\n"));
assert.equal(JSON.parse(pbjText.slice(5))[0].playerResponse.adPlacements, undefined);

// 7. URLs que não são da API passam intactas
const other = await run(`fetch('https://www.youtube.com/s/player/base.js').then(r => r.json())`);
assert.ok(Array.isArray(other.adPlacements), 'não mexe em outras URLs');

// 8. desativado via localStorage => não injeta nada
const ctx2 = { ...ctx, localStorage: { getItem: () => '0' }, document: { documentElement: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }, dispatchEvent() {} }, JSON: { parse: JSON.parse, stringify: JSON.stringify } };
ctx2.window = ctx2;
vm.createContext(ctx2);
vm.runInContext(src, ctx2);
assert.equal(ctx2.document.documentElement.attrs['data-ytadblock'], 'off');
assert.equal(ctx2.JSON.parse, JSON.parse);

// 9. injeção dupla é ignorada
const parseBefore = ctx.JSON.parse;
vm.runInContext(src, ctx);
assert.equal(ctx.JSON.parse, parseBefore);

// 10. resposta só com o aviso anti-bloqueador (sem anúncio para contar) também sai limpa
const next = await run(`fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false').then(r => r.json())`);
assert.equal(next.auxiliaryUi.messageRenderers.enforcementMessageViewModel, undefined);
assert.equal(next.auxiliaryUi.messageRenderers.other, 1);

// 11. o heartbeat do player (chamado sem parar nas lives) não é interceptado
const hb = await run(`fetch('https://www.youtube.com/youtubei/v1/player/heartbeat?alt=json').then(r => r.json())`);
assert.ok(Array.isArray(hb.adPlacements), 'heartbeat passou intacto');

// 12. funções interceptadas se apresentam como as originais
assert.equal(run('Function.prototype.toString.call(fetch)'), originalFetchSource);
assert.match(run('Function.prototype.toString.call(JSON.parse)'), /native code/);
assert.match(run('Function.prototype.toString.call(Function.prototype.toString)'), /native code/);

// 13. XHR: responseText e responseType 'json' saem limpos
const xhrText = run(`(() => { const x = new XMLHttpRequest(); x.open('POST', 'https://www.youtube.com/youtubei/v1/player?x=1'); x.send(); return x.responseText; })()`);
assert.equal(JSON.parse(xhrText).adPlacements, undefined);
const xhrJson = run(`(() => { const x = new XMLHttpRequest(); x.open('POST', 'https://www.youtube.com/youtubei/v1/player'); x.responseType = 'json'; x.send(); return x.response; })()`);
assert.equal(xhrJson.playerAds, undefined);

console.log('✅ todos os testes passaram — eventos de bloqueio:', events);
