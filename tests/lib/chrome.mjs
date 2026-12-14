// Chrome isolado (perfil temporário, headless) controlado pelo protocolo de depuração,
// com a extensão carregada. Usado pelos testes de ponta a ponta.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const EXTENSION_DIR = fileURLToPath(new URL('../../extension', import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * headless: true  → sem janela (rápido, mas o YouTube para de enviar lives após ~40 s);
 *           false → janela fora da área visível da tela, para testes longos de live.
 */
export async function launchChrome({ withExtension = true, headless = true } = {}) {
  const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'ytab-chrome-'));
  const mode = headless
    ? ['--headless=new', '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36']
    : ['--window-position=-2400,-2400', '--disable-backgrounding-occluded-windows',
       '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
  const chrome = spawn(CHROME, [
    ...mode, `--user-data-dir=${profile}`, '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
    '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  let nextId = 1;
  const pending = new Map();
  let buf = '';
  chrome.stdio[4].on('data', (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });

  const extensionId = withExtension
    ? (await send('Extensions.loadUnpacked', { path: EXTENSION_DIR })).id
    : null;

  return {
    send,
    extensionId,
    /** Abre uma aba; `preload` (opcional) roda no mundo da página antes de qualquer script dela. */
    async open(url, { preload } = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Runtime.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      if (preload) await send('Page.addScriptToEvaluateOnNewDocument', { source: preload }, sessionId);
      await send('Page.navigate', { url }, sessionId);
      return {
        cdp: (method, params = {}) => send(method, params, sessionId),
        async eval(expression) {
          const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
          return r.result.value;
        },
        close: () => send('Target.closeTarget', { targetId }),
      };
    },
    async close() {
      chrome.kill();
      await sleep(500);
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      // O Chrome grava um índice das regras dentro da pasta da extensão; não faz parte do projeto.
      rmSync(join(EXTENSION_DIR, '_metadata'), { recursive: true, force: true });
    },
  };
}
