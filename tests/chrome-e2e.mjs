// Teste de ponta a ponta: abre vídeos do YouTube num Chrome isolado com a extensão e
// verifica se os anúncios somem desde o carregamento da página.
//
//   node tests/chrome-e2e.mjs [--no-ext] [videoId ...]
import { launchChrome, sleep } from './lib/chrome.mjs';

const args = process.argv.slice(2);
const withExtension = !args.includes('--no-ext');
const videos = args.filter((a) => !a.startsWith('--'));
if (!videos.length) videos.push('dQw4w9WgXcQ', 'kJQP7kiw5Fk', 'JGwWNGJdvx8');

const PROBE = `(() => {
  const mp = document.getElementById('movie_player');
  const v = mp && mp.querySelector('video');
  const pr = mp && mp.getPlayerResponse ? mp.getPlayerResponse() : null;
  const ipr = window.ytInitialPlayerResponse;
  return {
    title: document.title,
    marker: document.documentElement.getAttribute('data-ytadblock'),
    ipr_ads: ipr ? ['adPlacements','adSlots','playerAds'].filter(k => k in ipr) : 'sem ipr',
    player_ads: pr ? ['adPlacements','adSlots','playerAds'].filter(k => k in pr) : 'sem player',
    adShowing: !!mp && mp.classList.contains('ad-showing'),
    t: v ? +v.currentTime.toFixed(1) : null,
    paused: v ? v.paused : null,
    popup: !!document.querySelector('ytd-enforcement-message-view-model'),
    style: !!document.getElementById('ytadblock-style'),
  };
})()`;

const chrome = await launchChrome({ withExtension });
console.log(withExtension ? 'com a extensão' : '(controle: sem extensão)');
let failures = 0;
try {
  for (const vid of videos) {
    const tab = await chrome.open(`https://www.youtube.com/watch?v=${vid}`);
    let sawAd = false;
    let last;
    for (let s = 0; s < 8; s++) {
      await sleep(2000);
      last = await tab.eval(PROBE).catch((e) => ({ error: e.message }));
      if (last?.adShowing) sawAd = true;
    }
    console.log(JSON.stringify({ vid, sawAd, ...last }));
    if (withExtension && (sawAd || last?.popup || (last?.player_ads && last.player_ads.length))) failures++;
    await tab.close();
  }
  if (failures) {
    console.error(`FALHA: anúncio (ou aviso de bloqueador) em ${failures} de ${videos.length} vídeo(s).`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error('ERRO:', e.message);
  process.exitCode = 1;
} finally {
  await chrome.close();
}
