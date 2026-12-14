<div align="center">

<img src="https://raw.githubusercontent.com/anunezone/yt-adblock/main/extension/icons/icon-512.png" width="96" height="96" alt="YT AdBlock">

<h1>YT AdBlock</h1>

<h3>Sem anúncio. E sem ficar 40 segundos atrás do ao vivo.</h3>

<p>Extensão para <strong>Safari</strong> e <strong>Chrome</strong> que bloqueia anúncios no YouTube<br>
e usa a sobra de buffer para puxar as lives de volta ao tempo real.</p>

<a href="extension/manifest.json"><img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-D93025?style=flat-square"></a>
<a href="LICENSE"><img alt="Licença" src="https://img.shields.io/github/license/anunezone/yt-adblock?style=flat-square&color=1F6F5C"></a>
<img alt="Versão" src="https://img.shields.io/badge/vers%C3%A3o-2.0.0-2F4858?style=flat-square">
<img alt="Plataformas" src="https://img.shields.io/badge/Safari%20%2B%20Chrome-macOS%20%2F%20desktop-4A4E69?style=flat-square">
<img alt="Testes" src="https://img.shields.io/badge/38%20testes-passando-6B7280?style=flat-square">

<sub>100% LOCAL　·　SEM CONTA　·　SEM TELEMETRIA　·　GPL-3.0</sub>

</div>

<br>

## Os dois incômodos

**O anúncio.** Você abre um vídeo de 4 minutos e recebe dois anúncios de 15 segundos antes. No feed, um card patrocinado a cada três vídeos. No meio de uma live, um intervalo que ninguém pediu — e o momento se perde.

**O atraso.** Você está numa live, alguém manda "olha o chat", e o chat está comentando algo que ainda não aconteceu na sua tela. O atraso de uma live é o caminho streamer → YouTube (fixo) somado ao buffer do player. Quem decide o ponto de reprodução é o servidor: mexer em flags, em readahead ou na posição do `<video>` faz o player se corrigir e o vídeo vai e volta.

O **YT AdBlock** ataca os dois na origem. O anúncio nunca é agendado — as instruções saem das respostas do player antes do player lê-las. E o atraso é encurtado **pela velocidade**, usando a única alavanca que o player respeita: a própria API.

<br>

## Como o anúncio desaparece

O bloqueio não é um filtro cosmético em cima do player. Ele acontece antes.

1. **Na origem** — `content/inject.js` roda no *main world* antes de qualquer script do YouTube e intercepta `ytInitialPlayerResponse`, `JSON.parse`, `fetch` e `XMLHttpRequest`. Das respostas de `/youtubei/v1/player`, `/next`, `/get_watch`, Shorts e playlists ele apaga `adPlacements`, `adSlots` e `playerAds`, remove o pop-up *"bloqueadores de anúncios não são permitidos"* e tira anúncios entre Shorts. Sem essas instruções, o player não agenda anúncio.
2. **Se ainda assim tocar** — `content/content.js` entra como plano B: silencia, acelera, pula para o fim e clica em **Pular**. Quando o anúncio vem de uma fonte separada do conteúdo (o caso normal), tudo isso é seguro. Quando é **costurado no próprio vídeo ou na live**, só silencia — acelerar ali estragaria o conteúdo e, numa live, faria o player ir e voltar.
3. **Na página** — 32 seletores CSS escondem feed, busca, banners, anúncios laterais, masthead, Shorts patrocinados e o pop-up anti-bloqueador.
4. **Na rede** — 7 regras `declarativeNetRequest` bloqueiam doubleclick, googlesyndication, googleadservices, `/pagead/`, `/api/stats/ads` e `/get_midroll_`. Uma regra de **allow** mantém `ad_status.js` liberado: o player precisa dele para funcionar.

> O contador no ícone da barra soma os anúncios bloqueados. A contagem é local, por aba e acumulada — não sai do navegador.

<br>

## Como a live volta ao tempo real

O motor lê o buffer e o atraso que o **próprio YouTube** mede. Havendo sobra de buffer acima de uma almofada de segurança, ele acelera — até **1,25×**, com o tom da voz preservado. Quando o buffer começa a cair, freia; perto de travar, recompõe a **0,95×**. Tudo pela API do player, com histerese para não oscilar.

| Modo | Buffer guardado | Para quem |
| :--- | :---: | :--- |
| **Desligado** | — | Não mexe na live; o YouTube decide o atraso. |
| **Automático** *(padrão)* | adaptativo | A almofada sobe depois de um quase-travamento e desce devagar quando tudo está calmo. Nada para configurar. |
| **Equilibrado** | ~4 s | Bom para a maioria das conexões. |
| **Agressivo** | ~3 s | Mais perto do ao vivo; pede internet boa. |
| **Extremo** | ~2 s | O mais perto possível — nunca menos que um trecho da live. Pode travar em rede instável. |
| **Personalizado** | 1–6 s | Você escolhe a folga; o controle proporcional trabalha entre 0,90× e 1,15×. |

**Onde ver:** ao lado do selo AO VIVO (atraso, buffer e velocidade) e no popup — atraso, buffer, velocidade, segundos recuperados, travadas, **Ir para o ao vivo** e **Copiar diagnóstico**.

<br>

## O que este motor faz e o ZeroDelay não fazia

O redutor é derivado do [ZeroDelay](https://github.com/joaogfc/ZeroDelay) (GPL-3.0, créditos completos em [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). As mudanças não são cosméticas — cada uma nasceu de um comportamento real do player:

| Comportamento do player | Resposta do YT AdBlock |
| :--- | :--- |
| O selo AO VIVO não está visível (player estreito, layout novo) | O controle roda de qualquer forma; os indicadores flutuam no canto do vídeo. |
| Você voltou a live para rever (DVR) | Respeita sua escolha — não puxa de volta para o ao vivo. |
| Anúncio tocando | O motor não mexe na velocidade; quem manda é o pulador. |
| Atraso ≥ 30 s | Salta para o ao vivo, com intervalo de 20 s — não 4 vezes por segundo. |
| O player ignora a velocidade pedida | Para de insistir em vez de brigar com o player. |
| Extensão atualizada ou desligada | A aba antiga volta sozinha a 1×. |
| Buffer curto do navegador (comum no Safari) | **Orçamento de freio:** nunca deixa o atraso maior do que seria sem a extensão. |
| Você escolheu 1,5× manualmente | O motor respeita a sua velocidade. |

Esses cenários não são promessas em prosa: estão no simulador (`tests/engine-sim.test.mjs`), que roda o motor real contra um player de live falso.

<br>

## Arquitetura

```mermaid
flowchart TB
    subgraph pagina["Página do YouTube"]
        direction LR
        MAIN["MAIN world<br/>inject.js · engine.js"]
        ISO["Mundo isolado<br/>content.js · bridge.js"]
    end

    MAIN -->|"remove anúncios antes<br/>do player ler"| PLAYER["Player<br/>youtubei/v1"]
    ISO -->|"plano B: silencia,<br/>acelera, clica Pular"| PLAYER
    MAIN -->|"setPlaybackRate"| PLAYER
    ISO <-->|"lat_* no storage"| BG["Service worker<br/>background.js"]
    BG -->|"7 regras DNR"| NET["Rede<br/>doubleclick · ads"]
    BG -->|"diagnóstico"| NATIVE["App nativo (Safari)<br/>diagnostics.jsonl"]
```

| Camada | Arquivos | Responsabilidade |
| :--- | :--- | :--- |
| **Bloqueio na origem** | `content/inject.js` | Strip das respostas do player, pop-up anti-bloqueador, anúncios de Shorts. |
| **Rede de segurança** | `content/content.js` | CSS, pulador de anúncio, contagem por aba. |
| **Motor de latência** | `latency/engine.js` · `controller.js` · `rate-applier.js` · `telemetry.js` | Controle de velocidade, aplicação da taxa, estatísticas da sessão. |
| **Configuração** | `latency/settings.js` · `bridge.js` | Modos, limites e migração das opções antigas. |
| **Rede** | `rules/ads.json` | 7 regras `declarativeNetRequest`. |
| **Interface** | `popup/` | Modos, indicadores, diagnóstico. |
| **Nativo** | `native/` (Swift) | App hospedeiro do Safari + handler que grava o diagnóstico. |

<br>

## Instalação

<details open>
<summary><strong>Chrome — carregar sem compactação</strong></summary>

<br>

1. Abra `chrome://extensions`.
2. Ligue o **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação** e selecione a pasta `extension/` deste projeto.

Não mova nem apague a pasta depois: o Chrome lê a extensão direto dela.

</details>

<details>
<summary><strong>Safari — com conta Apple gratuita</strong></summary>

<br>

O Safari só mantém extensões assinadas por um certificado da Apple. Um certificado **Apple Development** pode ser criado de graça com qualquer Apple ID:

1. Instale o **Xcode** pela App Store (grátis).
2. Abra o Xcode ▸ **Settings ▸ Accounts** ▸ **+** ▸ **Apple ID** e entre com sua conta.
3. Selecione a equipe **"(Personal Team)"** ▸ **Manage Certificates…** ▸ **+** ▸ **Apple Development**.
4. Rode `./build.sh --install` — o script detecta o certificado e assina com ele.
5. Em **Safari ▸ Ajustes ▸ Extensões**, marque **YT AdBlock** e, em **Editar sites…**, deixe o youtube.com como **Permitir**.

O certificado vale 1 ano; depois é só renovar no Xcode e rodar o `build.sh` de novo.

Se `security find-identity -v -p codesigning` não listar o certificado (ou o `codesign` disser *"unable to build chain to self-signed root"*), falta o intermediário da Apple: baixe [AppleWWDRCAG3.cer](https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer) e dê dois cliques para adicioná-lo ao Keychain de login.

</details>

<details>
<summary><strong>Safari — sem certificado</strong></summary>

<br>

```bash
./build.sh --install
```

1. **Safari ▸ Ajustes ▸ Avançado** → marque **"Mostrar recursos para desenvolvedores web"**.
2. **Safari ▸ Ajustes ▸ Desenvolvedor** → marque **"Permitir extensões sem assinatura"**.
3. **Safari ▸ Ajustes ▸ Extensões** → marque **YT AdBlock**; em **Editar sites…** permita o youtube.com.

> Sem certificado, o Safari **remove** a extensão toda vez que é reaberto. É preciso repetir os passos 2 e 3 a cada vez.

</details>

<details>
<summary><strong>Desinstalar</strong></summary>

<br>

- **Chrome:** `chrome://extensions` ▸ **Remover**.
- **Safari:** desmarque em **Safari ▸ Ajustes ▸ Extensões** e apague `~/Applications/YT AdBlock.app`.

</details>

<br>

## Build

O `build.sh` compila o `.app` do Safari **só com as Command Line Tools** — não precisa do Xcode. Ele gera um binário universal (arm64 + x86_64), injeta a versão do `manifest.json` no `Info.plist`, copia a Web Extension para o `.appex` e assina.

```bash
./build.sh            # gera build/YT AdBlock.app
./build.sh --install  # assina, copia para ~/Applications e registra no Safari
```

Dois detalhes que parecem estranhos e são propositais:

- **Timestamp no nome do popup e do background.** O Safari guarda páginas da extensão em memória pelo endereço; sem reiniciar, continuaria mostrando o popup antigo. Um nome novo a cada build força o recarregamento.
- **`nativeMessaging` só no build do Safari.** A permissão é adicionada ao manifest empacotado, porque no Chrome ela geraria um aviso sem uso.

<br>

## Testes

```bash
node tests/inject.test.mjs          # limpeza das respostas do player (JSON.parse, fetch, XHR)
node tests/skipper.test.mjs         # pulador: anúncio normal, de live e restauração
node --test tests/latency/          # controlador, aplicador de velocidade e telemetria
node tests/engine-sim.test.mjs      # motor real contra um player de live simulado
node tests/chrome-e2e.mjs           # vídeos reais no Chrome, com e sem (--no-ext) a extensão
node tests/live-e2e.mjs [url] [modo] [--visible] [--seconds=N]
```

O simulador cobre rede boa, buffer curto do Safari, DVR, anúncio, salto, aba órfã e velocidade escolhida pelo usuário. Os dois últimos scripts dependem de rede e de um Chrome real — e o YouTube para de enviar lives ao Chrome automatizado após ~40 s, o que está documentado no próprio teste.

<br>

## Privacidade

- **Nenhuma conta, nenhum servidor.** A extensão não faz requisição para fora do YouTube.
- **Nada de telemetria.** As estatísticas da sessão vivem na memória da aba e morrem com ela. A única forma de sair é você clicar em **Copiar diagnóstico**.
- **Diagnóstico do Safari é local.** A cada 10 s o motor envia um resumo **sem URL** ao app nativo, que grava em `~/Library/Containers/local.ytadblock.extension/Data/Library/Application Support/diagnostics.jsonl`, com rotação em 2 MB. Serve para entender o player no Safari, onde não dá para inspecionar a página de fora.
- **Permissões mínimas:** `storage`, `declarativeNetRequest` e host permissions restritas a `youtube.com` e `youtube-nocookie.com`.

<br>

## Estrutura

```
extension/              Web Extension (Manifest V3) — roda no Safari e no Chrome
  manifest.json
  background.js         contador total, badge, regras de rede, migração, diagnóstico
  content/inject.js     limpeza das respostas do player (main world)
  content/content.js    CSS, pulador de anúncio, pop-up anti-bloqueador
  latency/settings.js   modos e opções do redutor (chaves "lat_*")
  latency/bridge.js     ponte entre o storage da extensão e o motor
  latency/engine.js     motor do redutor (main world) — do ZeroDelay, adaptado
  latency/controller.js controlador de velocidade — do ZeroDelay
  latency/rate-applier.js, telemetry.js
  popup/                janela do ícone da barra
  rules/ads.json        regras declarativeNetRequest
native/                 app hospedeiro + handler da extensão (Swift; grava o diagnóstico)
tools/make_icons.py     gera os ícones (Pillow para o ícone do app)
tests/                  testes (veja acima)
build.sh                compila, assina e instala o .app (--install)
```

<br>

## Limitações

O YouTube muda o site com frequência para driblar bloqueadores. Se algum anúncio voltar a aparecer, o plano B (pular automaticamente) costuma segurar; ajustes em `inject.js` (chaves e URLs interceptadas) e nos seletores de `content.js` resolvem a maioria dos casos.

No Safari sem certificado, a extensão precisa ser reativada a cada abertura do navegador. O redutor depende do buffer disponível: em conexões muito instáveis, o **Automático** prioriza não travar em vez de colar no ao vivo — é uma escolha, não um defeito.

<br>

## Licença e créditos

**GPL-3.0** (veja [LICENSE](LICENSE)). O projeto inteiro adota essa licença porque o redutor de atraso é derivado de código GPL-3.0.

| Projeto | Papel | Licença |
| :--- | :--- | :--- |
| [ZeroDelay](https://github.com/joaogfc/ZeroDelay) — © 2026 João Gustavo França | Base de `latency/engine.js`, `controller.js`, `rate-applier.js` e `telemetry.js` | GPL-3.0-or-later |
| [live-catch-up](https://github.com/yudai-tiny-developer/live-catch-up) — yudai-tiny-developer | Base do ZeroDelay | MIT / Apache-2.0 |

Cada arquivo derivado traz no cabeçalho a origem, e as mudanças locais estão marcadas com `YT AdBlock:`. Os avisos completos, incluindo o texto MIT preservado, estão em [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

<br>

---

<div align="center">

<h3>Volte a assistir no mesmo segundo que todo mundo.</h3>

<p>Carregue a pasta <code>extension/</code> no Chrome — ou rode <code>./build.sh --install</code> para o Safari.</p>

<sub>FEITO NO BRASIL　·　SEM CONTA　·　SEM RASTREAMENTO</sub>

</div>
