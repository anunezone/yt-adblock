// Copiado do ZeroDelay v1.5.0 (https://github.com/joaogfc/ZeroDelay, GPL-3.0-or-later, inject.js),
// usado no YT AdBlock sob a mesma licença. Mudanças locais marcadas com "YT AdBlock:":
//   - liga o controle mesmo sem a área do selo AO VIVO (indicadores flutuam no vídeo);
//   - freio com orçamento: nunca soma mais que 1 s de atraso além do que a aceleração tirou;
//   - diagnóstico periódico (_ytab_diag) para o app nativo no Safari;
//   - sem a parte de doação; em vídeos que não são live, não consulta as estatísticas.
//
// ZeroDelay — keep YouTube live streams in real time
// Author: João Gustavo França <joao@solitus.com.br> (https://github.com/joaogfc)

(() => {
    // YT AdBlock: se o navegador rodar isto no mundo isolado (ignorando "world": "MAIN"), não
    // faz nada; o content script vê a falta da marca e injeta de novo no mundo da página.
    try { const ext = globalThis.browser || globalThis.chrome; if (ext && ext.runtime && ext.runtime.id) return; } catch { /* página */ }
    if (window.__ytabLatencyEngine) return;
    window.__ytabLatencyEngine = true;
    if (/^\/live_chat/.test(location.pathname)) return;   // YT AdBlock: o chat da live não tem player
    try { document.documentElement.setAttribute('data-ytadblock-live', '1'); } catch { /* sem <html> ainda */ }
    // Catch-up control logic lives in engine/controller.js (a classic script
    // injected just before this one) — unit-tested in test/controller.test.mjs.
    // If it somehow didn't load, we stay safely at 1.0x (no acceleration).
    // A fresh controller is created per attach (see detect_and_attach) so one
    // stream's EMAs/hysteresis never steer the first seconds of the next one.
    const zd = (typeof window !== 'undefined' && window.ZeroDelay) ? window.ZeroDelay : null;
    const classicFactory = (zd && typeof zd.createController === 'function') ? zd.createController : null;
    const bandFactory = (zd && typeof zd.createBandController === 'function') ? zd.createBandController : null;
    // Local telemetry (engine/telemetry.js, injected alongside the controller):
    // powers "Copy diagnostics" + the session summary. Optional — a load failure
    // only disables those two popup buttons, never the engine itself.
    const sampleLogFactory = (zd && typeof zd.createSampleLog === 'function') ? zd.createSampleLog : null;
    const sessionStatsFactory = (zd && typeof zd.createSessionStats === 'function') ? zd.createSessionStats : null;
    const rateFactory = (zd && typeof zd.createRateApplier === 'function') ? zd.createRateApplier : null;

    function is_gecko_engine() {
        try { return typeof CSS !== 'undefined' && CSS.supports?.('-moz-appearance:none') === true; }
        catch { /* fall through to UA fallback */ }
        return typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent || '');
    }

    // Pick the controller for the current settings: the buffer-regulation one
    // ("Personalizado") when `band` is on, otherwise the classic catch-up one. Both
    // expose the same calcPlaybackRate signature so the hot loop is agnostic.
    function make_controller(settings) {
        const s = settings || {};
        if (s.band && bandFactory) return bandFactory(s.centerBuffer);
        return classicFactory ? classicFactory() : null;
    }

    let controller = make_controller(null);
    // YT AdBlock: a pausa de 900 ms entre degraus de velocidade (feita para o Firefox) vale para
    // todos — no Safari, mudanças seguidas de velocidade também podem desalinhar áudio e vídeo.
    const rate_applier = rateFactory ? rateFactory({ gecko: is_gecko_engine(), minHoldMs: 900 }) : null;
    let controller_band = false;   // whether `controller` is the band variant
    let controller_center = null;  // its center (to detect slider changes)
    // Buffer level below which the health indicator turns red — shared with the
    // controller's own back-off threshold (falls back if the controller is absent).
    const BUFFER_WARN = controller ? controller.WARN_BUFFER : 2.5;

    // Build "<span translate="no">TEXT</span>" via DOM (no innerHTML): avoids the
    // Trusted-Types dependency on YouTube and the addons-linter UNSAFE_VAR_ASSIGNMENT
    // warning. translate="no" keeps Google Translate from mangling the numbers.
    function setChip(el, text) {
        el.textContent = '';
        const span = document.createElement('span');
        span.setAttribute('translate', 'no');
        span.textContent = text;
        el.appendChild(span);
    }

    function update_playbackRate(playbackRate) {
        const video = video_instance();
        if (video) {
            setChip(button_playbackrate, video.playbackRate.toFixed(2) + 'x');

            if (video.playbackRate === playbackRate) {
                button_playbackrate.style.color = '#ff8983';
            } else {
                button_playbackrate.style.color = '#eee';
            }

            button_playbackrate.style.display = 'inline-block';
        } else {
            button_playbackrate.style.display = 'none';
        }
    }

    function hide_playbackRate() {
        button_playbackrate.style.display = 'none';
    }

    function update_latency(latency, isAtLiveHead) {
        if (isAtLiveHead) {
            setChip(button_latency, isFinite(latency) ? latency.toFixed(2) + 's' : '—');
        } else {
            setChip(button_latency, '(DVR)');
        }

        button_latency.style.display = 'inline-block';
    }

    function hide_latency() {
        button_latency.style.display = 'none';
    }

    function update_health(health) {
        setChip(button_health, isFinite(health) ? health.toFixed(2) + 's' : '—');

        // Warn (red) when the buffer is running low.
        if (health < BUFFER_WARN) {
            button_health.style.color = '#ff8983';
        } else {
            button_health.style.color = '#eee';
        }

        button_health.style.display = 'inline-block';
    }

    function hide_health() {
        button_health.style.display = 'none';
    }

    function update_estimation(seekableEnd, current, isAtLiveHead) {
        const video = video_instance();
        if (!video) {
            hide_estimation();
            return;
        }
        addWithLimit(seekableEnds, seekableEnd);
        const streamHasProbablyEnded = allElementsEqual(seekableEnds);
        const estimated_seconds = (seekableEnd - current) / (streamHasProbablyEnded ? video.playbackRate : video.playbackRate - 1.0);
        if (!isAtLiveHead && isFinite(estimated_seconds)) {
            const estimated_time = new Date(Date.now() + estimated_seconds * 1000.0).toLocaleTimeString();
            setChip(button_estimation, '(' + estimated_time + ')');
            button_estimation.style.display = 'inline-block';
        } else {
            button_estimation.style.display = 'none';
        }
    }

    function hide_estimation() {
        button_estimation.style.display = 'none';
    }

    function update_current(current, seekableEnd, isAtLiveHead, videoId) {
        const current_time = isFinite(current) ? format_time(current) : '--:--';

        if (isAtLiveHead) {
            setChip(button_current, current_time);
        } else {
            const seekableEnd_time = isFinite(seekableEnd) ? format_time(seekableEnd) : '--:--';
            setChip(button_current, current_time + ' / ' + seekableEnd_time);
        }

        if (videoId) {
            const current_time_url = addParamsToUrl('https://www.youtube.com/watch', { v: videoId, t: format_time_hms(current) });
            button_current.setAttribute('current', `${current_time_url}#\n${current_time}`);
        } else {
            button_current.removeAttribute('current'); // no video id — nothing valid to copy
        }

        button_current.style.display = 'inline-block';
    }

    function hide_current() {
        button_current.style.display = 'none';
    }

    const applied_rate = () => rate_applier ? rate_applier.getState().applied_rate : 1.0;

    // YT AdBlock: orçamento do freio. O controlador clássico desacelera um pouco (até 0,95x)
    // quando o buffer está fino e caindo. Num player que guarda pouco buffer por natureza (ex.:
    // Safari), isso dispararia sem parar e o atraso só cresceria. Aqui o freio só pode devolver
    // o que a aceleração já tirou, mais BRAKE_ALLOWANCE segundos. O modo Personalizado (band)
    // desacelera de propósito e fica de fora.
    const BRAKE_ALLOWANCE = 1.0;
    function brake_allowed() {
        if (controller_band || !session_stats) return true;
        const s = session_stats.snapshot();
        return (s.rebuiltSec || 0) < (s.recoveredSec || 0) + BRAKE_ALLOWANCE;
    }

    // YT AdBlock: se o player ignora a velocidade pedida (algumas lives travam em 1x), o original
    // reenviava 4x/s para sempre. Depois de 20 pedidos ignorados seguidos, espera 30 s.
    let rate_ignored = 0;
    let rate_ignored_until = 0;
    // YT AdBlock: almofada mínima da live atual = um trecho. O YouTube entrega a live em trechos
    // de targetDurationSec (5 s em "latência normal", 2 s em baixa, ~1 s em ultrabaixa) e o
    // buffer sobe e desce um trecho inteiro a cada entrega. Com menos folga que isso, cada
    // trecho que chega um pouco atrasado vira travada. No simulador com atrasos de rede de até
    // 1,5–3 s (tests/engine-sim.test.mjs): sem piso, o Extremo travou ~27 vezes em 10 min e o
    // Automático ~1; com piso de um trecho, 0 em todos os modos, custando ~1 s de atraso.
    // Vale para os modos prontos; no Personalizado a faixa escolhida pelo usuário é respeitada.
    let min_cushion = 0;
    let min_cushion_checked_at = 0;
    function stream_min_cushion() {
        const now = Date.now();
        if (min_cushion > 0 || now - min_cushion_checked_at < 5000) return min_cushion;
        min_cushion_checked_at = now;
        try {
            const formats = player.getPlayerResponse?.()?.streamingData?.adaptiveFormats || [];
            let seg = 0;
            for (const f of formats) seg = Math.max(seg, Number(f.targetDurationSec) || 0);
            if (seg > 0) min_cushion = Math.min(seg, 8);
        } catch { /* sem resposta do player ainda */ }
        return min_cushion;
    }

    function set_playbackRate(speed, latency, health, bufferTarget, auto) {
        if (!controller || !rate_applier) return;
        let rate = controller.calcPlaybackRate(speed, latency, health, bufferTarget, auto,
            controller_band ? 0 : stream_min_cushion());
        if (rate < 1.0 && !brake_allowed()) rate = 1.0;
        const settled = rate_applier.apply(player, rate, video_instance());
        const asked = rate_applier.quantizeRate(rate);
        if (!settled && Math.abs(asked - 1.0) > 0.01 && !rate_applier.getState().yielded_to_user) {
            if (++rate_ignored >= 20) { rate_ignored = 0; rate_ignored_until = Date.now() + 30000; }
        } else {
            rate_ignored = 0;
        }
    }

    function reset_playbackRate() {
        if (rate_applier) rate_applier.reset(player, video_instance());
    }

    // Catch-up control logic + its tunables/state now live in
    // engine/controller.js (unit-tested via test/controller.test.mjs).

    // (`skipThreathold` keeps the storage key's historical typo — see common.js.)
    // YT AdBlock: o original chamava seekToLiveHead 4x/s enquanto o atraso ficasse >= limite
    // (e o player ignora quando já se acha "no ao vivo"), contando cada tentativa como salto e
    // cada "carregando" como travada. Agora: no máximo 1 salto a cada 20 s, e nunca enquanto o
    // usuário está revendo a live (DVR).
    const SKIP_COOLDOWN_MS = 20000;
    let last_skip = 0;
    function skip_if_over_threshold(latency, skipThreathold) {
        if (!caps?.seekLive || !caps?.stateObject) return;
        const now = Date.now();
        if (user_dvr || now - last_skip < SKIP_COOLDOWN_MS) return;
        if (player && latency >= skipThreathold) {
            if (player.getPlayerStateObject()?.isPlaying) {
                last_skip = now;
                our_seek_until = now + 3000;
                player.seekToLiveHead();
                if (caps.playVideo) player.playVideo();
                if (session_stats) session_stats.onJump();
            }
        }
    }

    /** Jump to the live edge on demand (keyboard shortcut / popup chip). No latency threshold — the viewer asked for it. */
    function seek_to_live() {
        if (!player || !caps?.seekLive) return;
        our_seek_until = Date.now() + 3000;   // YT AdBlock: não é "voltar a live" do usuário
        user_dvr = false;
        player.seekToLiveHead();
        if (caps.playVideo) player.playVideo();
        if (session_stats) session_stats.onJump();
    }

    function video_instance() {
        if (!video?.parentNode && player) {
            video = player.querySelector('video.html5-main-video');
        }
        return video;
    }

    function format_time(seconds) {
        const hs = Math.floor(seconds / 3600.0);
        const ms = Math.floor((seconds % 3600) / 60.0);
        const ss = Math.floor(seconds % 60);

        const h = hs > 0 ? `${String(hs)}:` : '';
        const m = String(ms).padStart(hs > 0 ? 2 : 1, '0');
        const s = String(ss).padStart(2, '0');

        return `${h}${m}:${s}`;
    }

    function format_time_hms(seconds) {
        const hs = Math.floor(seconds / 3600.0);
        const ms = Math.floor((seconds % 3600) / 60.0);
        const ss = Math.floor(seconds % 60);

        const h = hs > 0 ? `${String(hs)}h` : '';
        const m = String(ms).padStart(hs > 0 ? 2 : 1, '0');
        const s = String(ss).padStart(2, '0');

        return `${h}${m}m${s}s`;
    }

    function addWithLimit(arr, newElement, limit = 5) {
        arr.push(newElement);
        if (arr.length > limit) {
            arr.splice(0, arr.length - limit);
        }
        return arr;
    }

    function allElementsEqual(arr, limit = 5) {
        if (arr.length < limit) return false;
        return arr.every(el => el === arr[0]);
    }

    function addParamsToUrl(url, params) {
        const urlObj = new URL(url);
        for (const [key, value] of Object.entries(params)) {
            urlObj.searchParams.set(key, value);
        }
        return urlObj.toString();
    }

    function create_elem(elem_name, elem_classes) {
        const elem = document.createElement(elem_name);
        elem.classList.add(...elem_classes);
        elem.style.display = 'none';
        elem.style.cursor = 'default';
        elem.style.textAlign = 'center';
        elem.style.width = 'auto';
        elem.style.height = 'auto';
        elem.style.color = '#eee';
        elem.style.fontWeight = 'normal';
        elem.style.paddingLeft = '8px';
        elem.style.paddingRight = '8px';
        return elem;
    }

    const button_playbackrate = create_elem('button', ['_live_catch_up_playbackrate', 'ytp-button']);

    const button_latency = create_elem('button', ['_live_catch_up_latency', 'ytp-button']);

    const button_health = create_elem('button', ['_live_catch_up_health', 'ytp-button']);

    const button_estimation = create_elem('button', ['_live_catch_up_estimation', 'ytp-button']);

    const msg_current = create_elem('button', ['_live_catch_up_msg_current', 'ytp-button']);
    setChip(msg_current, 'Copied!');
    msg_current.style.position = 'fixed';

    const button_current = create_elem('button', ['_live_catch_up_current', 'ytp-button']);
    button_current.addEventListener('click', () => {
        const link = button_current.getAttribute('current');
        if (!link) return;
        navigator.clipboard.writeText(link);

        msg_current.style.translate = '-32px -16px';
        msg_current.style.display = 'inline-block';

        clearTimeout(msg_current_timeout);
        msg_current_timeout = setTimeout(() => {
            msg_current.style.display = 'none';
        }, 4000);
    });

    let player;
    let video;
    let interval;
    let interval_count = 0;
    let seekableEnds = [];
    let msg_current_timeout;
    let current_settings;
    let last_active_ping = 0;
    let last_meta_key = null;     // dedupes _live_catch_up_video_meta dispatches
    let sample_log = sampleLogFactory ? sampleLogFactory() : null;          // diagnostics ring log
    let session_stats = sessionStatsFactory ? sessionStatsFactory() : null; // session summary counters

    // --- Resilience state (R1/R2/R3) ----------------------------------------
    // The engine drives entirely off UNDOCUMENTED player methods. `caps` records
    // which ones actually exist (probed once per attach); the hot loop is guarded
    // so a YouTube-side refactor degrades gracefully instead of throwing 4x/sec.
    let caps = null;              // probed player capabilities (or null)
    let engine_degraded = false;  // gave up until the next navigation
    let tick_errors = 0;          // consecutive errors in the hot loop
    let bound_video = null;       // video element we've attached listeners to
    let detect_interval = null;   // player-detection poll (managed by start_detection)
    const MAX_TICK_ERRORS = 8;    // ~2s of failures in a row before giving up

    // --- Stall watchdog ------------------------------------------------------
    // If the live keeps buffering while the extension is enabled, the chosen
    // mode is probably too aggressive for this connection. We notify the content
    // script, which offers a one-tap switch to a calmer, more-buffered mode.
    let stall_times = [];
    let last_stall = 0;
    let stall_cooldown_until = 0;
    // Only real LIVE buffering counts. On a VOD/replay 'waiting' is just normal
    // seeking, and while an AD plays it buffers in the SAME <video> element — both
    // fire 'waiting' and are false positives, so we skip them.
    function is_live_stream() {
        try { return player?.getVideoData?.()?.isLive === true; } catch { return false; }
    }
    function is_ad_showing() {
        const cl = player?.classList;
        return !!cl && (cl.contains('ad-showing') || cl.contains('ad-interrupting'));
    }
    // YT AdBlock: voltar a live para rever (seek para trás que não foi nosso) desliga a
    // aceleração e o salto até o usuário voltar ao ao vivo — o original puxava de volta.
    let user_dvr = false;
    const USER_PAUSE_MS = 3000;
    let our_seek_until = 0;
    let last_position = null;
    function on_video_seeking() {
        const v = video_instance();
        const now = Date.now();
        if (!v || now < our_seek_until) return;
        if (last_position !== null && v.currentTime < last_position - 2) user_dvr = true;
    }

    // YT AdBlock: pausar a live também é escolha do usuário — ao voltar a tocar depois de uma
    // pausa de verdade, ele fica atrás de propósito (como no DVR) até clicar em AO VIVO.
    let paused_at = 0;
    function on_video_pause() {
        paused_at = is_ad_showing() ? 0 : Date.now();
    }
    function on_video_play() {
        if (paused_at && !is_ad_showing() && Date.now() - paused_at > USER_PAUSE_MS) user_dvr = true;
        paused_at = 0;
    }

    // YT AdBlock: o live_latency_secs do YouTube vira "0.00s" sempre que o player não está no
    // ao vivo — por exemplo quando a live volta ~2 min atrás depois de um anúncio no início
    // (medido no Safari e no Chrome). Com isso o ZeroDelay achava que não havia atraso e nunca
    // saltava. Nesse caso o atraso real vem do relógio: agora − ingestionTime (o instante em
    // que o trecho que está tocando chegou ao YouTube; bate com o do YouTube em ±0,1 s).
    function real_latency(stats_latency, progress) {
        if (isFinite(stats_latency) && stats_latency > 0) return stats_latency;
        const ingestion = progress ? Number(progress.ingestionTime) : NaN;
        if (isFinite(ingestion) && ingestion > 1e9) {
            const l = Date.now() / 1000 - ingestion;
            if (l > 0 && l < 12 * 3600) return l;
        }
        return stats_latency;
    }

    function on_video_waiting() {
        if (!current_settings?.enabled) return;
        if (!is_live_stream() || is_ad_showing()) return;   // live only; never during ads
        const now = Date.now();
        if (now < our_seek_until) return;   // YT AdBlock: "carregando" do nosso próprio salto
        if (now < stall_cooldown_until || now - last_stall < 5000) return;
        last_stall = now;
        if (session_stats) session_stats.onStall();
        stall_times = stall_times.filter(t => now - t < 90000);
        stall_times.push(now);
        if (stall_times.length >= 2) {
            stall_times = [];
            stall_cooldown_until = now + 300000; // ~5 min before offering again
            document.dispatchEvent(new CustomEvent('_live_catch_up_stall'));
        }
    }

    // --- Resilience helpers (R1/R3) -----------------------------------------
    // Probe the private player API surface once, so a missing method is a known
    // "skip that feature" instead of a per-tick exception.
    function probe_caps(p) {
        const has = name => typeof p?.[name] === 'function';
        return {
            stats: has('getStatsForNerds'),
            progress: has('getProgressState'),
            videoData: has('getVideoData'),
            setRate: has('setPlaybackRate'),
            getRate: has('getPlaybackRate'),
            seekLive: has('seekToLiveHead'),
            playVideo: has('playVideo'),
            stateObject: has('getPlayerStateObject'),
        };
    }

    function hideAllIndicators() {
        floating_box.style.display = 'none';   // YT AdBlock: a caixa flutuante some junto
        hide_playbackRate();
        hide_latency();
        hide_health();
        hide_estimation();
        hide_current();
        emit_badge('');   // no live being tracked -> no stale number on the icon
    }

    // --- Latency badge (opt-in) ----------------------------------------------
    // Mirrors the current latency onto the toolbar icon, so the number is
    // glanceable without opening the popup. Deduped here (whole seconds), so
    // the content script only relays — and the service worker only wakes —
    // when the text actually changes.
    let last_badge = '';
    function emit_badge(text) {
        if (text === last_badge) return;
        last_badge = text;
        document.dispatchEvent(new CustomEvent('_zd_badge', { detail: text }));   // YT AdBlock: texto puro atravessa mundos no Safari
    }

    let a11y_labeled = false;
    /**
     * Set screen-reader labels on the player indicators (once; they're static).
     * @param {{playbackRate: string, latency: string, health: string, estimation: string, current: string}} labels - Localized strings from the settings detail (the engine has no chrome.i18n).
     */
    function apply_a11y_labels(labels) {
        if (a11y_labeled || !labels) return;
        const pairs = [
            [button_playbackrate, labels.playbackRate],
            [button_latency, labels.latency],
            [button_health, labels.health],
            [button_estimation, labels.estimation],
            [button_current, labels.current],
        ];
        for (const [el, text] of pairs) if (text) el.setAttribute('aria-label', text);
        a11y_labeled = true;
    }

    // Give up until the next navigation, once, without spamming the console. A
    // fresh (re)attach — initial load or SPA nav — clears this and retries.
    function degrade(reason) {
        if (engine_degraded) return;
        engine_degraded = true;
        clearInterval(interval);
        hideAllIndicators();
        console.warn(`[ZeroDelay] Paused: the YouTube player API looks different (${reason}). It will retry on the next video/navigation.`);
    }

    // One iteration of the hot loop, always called inside guarded_tick's
    // try/catch. Every private-API call is gated by `caps`; when the stats say
    // this isn't a catch-up-able live, indicators are hidden (never left stale).
    function run_tick(settings) {
        if (!caps || !caps.stats) { degrade('getStatsForNerds missing'); return; }

        // YT AdBlock: o motor agora se liga em qualquer player; num vídeo que não é live,
        // esconde os indicadores sem pagar o getStatsForNerds 4x/s.
        if (caps.videoData && !is_live_stream()) {
            hideAllIndicators();
            return;
        }
        place_indicators();

        const stats_for_nerds = player.getStatsForNerds();
        if (!stats_for_nerds || stats_for_nerds.live_latency_style !== '') {
            hideAllIndicators();
            return;
        }

        const health = Number.parseFloat(stats_for_nerds.buffer_health_seconds);
        const progress_state = caps.progress ? player.getProgressState() : null;
        const latency = real_latency(Number.parseFloat(stats_for_nerds.live_latency_secs), progress_state);

        // Throttled "watching a live" ping — drives usage tracking in the
        // content script (so only real live time counts).
        const active_now = Date.now();
        if (active_now - last_active_ping > 2000) {
            last_active_ping = active_now;
            document.dispatchEvent(new CustomEvent('_live_catch_up_active'));
        }

        // YT AdBlock: durante anúncios quem manda na velocidade é o pulador de anúncios.
        if (is_ad_showing()) return;
        const v_now = video_instance();
        if (v_now) last_position = v_now.currentTime;
        if (progress_state && progress_state.isAtLiveHead) user_dvr = false;
        // YT AdBlock: pausado não há o que controlar (e o atraso real só cresce).
        const paused_now = !!(v_now && v_now.paused);
        // Sem notícias da extensão há muito tempo (desligada/atualizada): volta a 1x e para.
        const orphaned = Date.now() - last_settings_at > ORPHAN_MS;

        if (caps.setRate && caps.getRate) {
            settings.enabled && !user_dvr && !paused_now && !orphaned && Date.now() >= rate_ignored_until
                ? set_playbackRate(settings.playbackRate, latency, health, settings.bufferTarget, settings.auto)
                : reset_playbackRate();
        }

        // Local telemetry: one sample per second of what the engine saw and did
        // (applied_rate is the player's own echo — what actually played, not
        // what we asked for). Page-memory only; see engine/telemetry.js.
        if (sample_log) sample_log.add(active_now, latency, health, applied_rate());
        if (session_stats && !paused_now) session_stats.onTick(active_now, applied_rate(), latency);
        maybe_push_diag(active_now, settings, stats_for_nerds, latency, health, progress_state);

        // Latency on the toolbar icon (whole seconds; a badge fits ~4 chars).
        if (settings.showBadge && isFinite(latency)) {
            emit_badge(latency >= 99.5 ? '99+' : Math.round(latency) + 's');
        } else {
            emit_badge('');
        }

        if (settings.skip && !orphaned) {
            skip_if_over_threshold(latency, settings.skipThreathold);
        }

        const want_update = interval_count++ % 4 === 0;
        settings.showPlaybackRate ? update_playbackRate(settings.playbackRate) : hide_playbackRate();
        if (progress_state) {
            settings.showLatency ? (want_update && update_latency(latency, progress_state.isAtLiveHead)) : hide_latency();
            settings.showHealth ? (want_update && update_health(health)) : hide_health();
            settings.showEstimation ? (want_update && update_estimation(progress_state.seekableEnd, progress_state.current, progress_state.isAtLiveHead)) : hide_estimation();
            settings.showCurrent ? update_current(progress_state.current, progress_state.seekableEnd, progress_state.isAtLiveHead, caps.videoData ? player.getVideoData()?.video_id : undefined) : hide_current();
        } else {
            hide_latency();
            hide_health();
            hide_estimation();
            hide_current();
        }
    }

    // Guards the 4x/second loop: a single YouTube-side change can't spin
    // exceptions forever — after MAX_TICK_ERRORS in a row we stop and wait for
    // the next navigation to retry (see degrade / detect_and_attach).
    function guarded_tick() {
        if (!player || engine_degraded) return;
        const settings = current_settings;
        if (!settings) return;
        try {
            run_tick(settings);
            tick_errors = 0;
        } catch (e) {
            if (++tick_errors >= MAX_TICK_ERRORS) degrade(e?.message || 'exception');
        }
    }

    // --- Background-proof tick driver ----------------------------------------
    // Chrome throttles hidden-tab timers to 1/s, and to 1/min after 5 minutes
    // (unless audible) — on a pure setInterval the engine slept while the tab
    // was minimized: no catch-up, no skip, stale chips, and the viewer came
    // back to a DVR'd stream 20s+ behind. 'timeupdate' comes from the media
    // pipeline, not the timer queue, so it keeps firing ~4x/s while the video
    // plays even in hidden tabs. Both drivers land on one shared throttle so
    // the foreground rate stays ~4-5 ticks/s (the controller's EMAs and the
    // auto-mode cooldown are tuned for 250ms ticks).
    let last_tick_ms = 0;
    function on_engine_tick() {
        const now = Date.now();
        if (now - last_tick_ms < 200) return;
        last_tick_ms = now;
        guarded_tick();
    }

    // Coming back to the foreground: tick immediately (fresh chips, and the
    // catch-up/skip logic sees the accumulated latency right away).
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            last_tick_ms = 0;
            on_engine_tick();
        }
    });

    // YT AdBlock: o content script reenvia as configurações a cada ~30 s. Se passar muito tempo
    // sem elas (extensão desligada ou atualizada — este script da página continuaria vivo), o
    // motor volta a 1x e para de saltar. Folga grande porque abas em 2º plano atrasam timers.
    const ORPHAN_MS = 150000;
    let last_settings_at = Date.now();

    document.addEventListener('_live_catch_up_load_settings', e => {
        let settings = e.detail;
        if (typeof settings === 'string') { try { settings = JSON.parse(settings); } catch { settings = null; } }
        if (!settings) return; // Firefox X-ray edge: detail failed to cross worlds
        last_settings_at = Date.now();
        current_settings = settings;
        if (settings.copiedLabel) {
            setChip(msg_current, settings.copiedLabel);
        }
        apply_a11y_labels(settings.a11yLabels);

        // Swap the controller only when the mode TYPE or the band center actually
        // changed — toggling an indicator must not reset the EMA. Switching
        // between classic and band (or moving the slider) starts a fresh EMA,
        // which is exactly what we want for a behavior change.
        const wantBand = !!settings.band;
        if (!controller || wantBand !== controller_band || (wantBand && settings.centerBuffer !== controller_center)) {
            controller = make_controller(settings);
            controller_band = wantBand;
            controller_center = settings.centerBuffer;
        }

        clearInterval(interval);
        if (engine_degraded) return; // paused until the next navigation retries
        if (settings.enabled || settings.skip || settings.showPlaybackRate || settings.showLatency || settings.showHealth || settings.showEstimation || settings.showCurrent || settings.showBadge) {
            // Fallback driver for paused/idle states — while the video PLAYS,
            // 'timeupdate' (bound in detect_and_attach) is what actually keeps
            // the loop alive in throttled background tabs.
            interval = setInterval(on_engine_tick, 250);
        } else {
            reset_playbackRate();
            hideAllIndicators();
        }
    });

    document.addEventListener('_live_catch_up_go_live', seek_to_live);

    // --- Video-meta bridge (per-channel mode memory) ------------------------
    // The content script (isolated world) can't call the private player API, so
    // the engine reports the current video's channel to it — used to remember /
    // restore the mode per channel. Deduped by video id so a stable video doesn't
    // spam the isolated world.
    function dispatch_video_meta() {
        const p = document.getElementById('movie_player');
        let video_id = '', channel_id = '';
        if (p && typeof p.getVideoData === 'function') {
            let vd;
            try { vd = p.getVideoData(); } catch { vd = null; }
            if (vd) {
                video_id = vd.video_id || '';
                channel_id = vd.channel_id || '';   // stable per-channel key
            }
        }
        if (video_id === last_meta_key) return;
        last_meta_key = video_id;
        document.dispatchEvent(new CustomEvent('_live_catch_up_video_meta', {
            detail: { video_id, channel_id },
        }));
    }

    // --- Diagnostics bridge ("Copy diagnostics" in the popup) ----------------
    // Request/response over CustomEvents, like the video-meta bridge above. The
    // engine only answers when it actually has live samples to report: a VOD or
    // idle frame stays silent, so the popup's timeout can say "open a live"
    // instead of copying an empty shell (and, with several frames listening,
    // the first response is by construction the one with the live). The payload
    // is engine-side truth only — the popup adds version/settings/mode from its
    // own world. Nothing here is persisted or sent anywhere; the viewer sees
    // the JSON on their clipboard and decides where it goes.
    document.addEventListener('_zd_diag_request', () => {
        const samples = sample_log ? sample_log.list() : [];
        if (!player || samples.length === 0) return;
        let vd = null;
        if (caps?.videoData) {
            try { vd = player.getVideoData(); } catch { vd = null; }
        }
        const rate_state = rate_applier ? rate_applier.getState() : null;
        document.dispatchEvent(new CustomEvent('_zd_diag_response', {
            detail: JSON.stringify({   // YT AdBlock: como texto, para atravessar mundos no Safari
                ok: true,
                degraded: engine_degraded,
                caps,
                video: vd ? { id: vd.video_id || '', channel: vd.channel_id || '', isLive: vd.isLive === true } : null,
                appliedRate: rate_state ? rate_state.applied_rate : 1.0,
                yieldedToUser: rate_state ? rate_state.yielded_to_user : false,
                minCushion: controller_band ? 0 : min_cushion,   // YT AdBlock
                userDvr: user_dvr,                               // YT AdBlock
                controller: (controller && typeof controller.getState === 'function') ? controller.getState() : null,
                session: session_stats ? session_stats.snapshot() : null,
                samples,
            }),
        }));
    });

    // --- Player detection + (re)attach (R2) ---------------------------------
    // Runs on first load AND on every SPA navigation (YouTube reuses the tab and
    // may rebuild the player bar). Idempotent: video listeners bind once per
    // element, buttons are only re-inserted when they've been detached.
    function buttons_attached(area) {
        return button_playbackrate.isConnected && area.contains(button_playbackrate);
    }

    // YT AdBlock: a área do selo AO VIVO, se estiver visível. O ZeroDelay original só ligava o
    // motor quando ela existia — num player estreito ou no layout novo do YouTube isso deixava
    // a live sem controle nenhum. Agora o controle liga de qualquer jeito e os indicadores
    // flutuam no canto do vídeo enquanto a área não aparece.
    function find_badge_area() {
        const time_display = document.getElementsByTagName('player-time-display')[0];
        let area = null;
        let badge = null;
        if (time_display) { // new-style YouTube embedded player
            area = time_display.querySelector('div.ytwPlayerTimeDisplayLiveDot');
            badge = time_display.querySelector('div.ytwPlayerTimeDisplayLiveDot > div');
        } else if (player) {
            area = player.querySelector('div.ytp-time-display:has(button.ytp-live-badge) div.ytp-time-wrapper');
            badge = player.querySelector('button.ytp-live-badge');
        }
        if (!area || !badge) return null;
        const box = badge.getBoundingClientRect();
        return box.width > 0 && box.height > 0 ? { area, badge } : null;
    }

    const floating_box = document.createElement('div');
    floating_box.className = '_ytab_live_chips';
    floating_box.style.cssText = 'position:absolute;top:12px;left:12px;z-index:70;display:flex;align-items:center;' +
        'gap:2px;padding:2px 4px;border-radius:6px;background:rgba(0,0,0,.6);transition:opacity .25s;pointer-events:auto';

    const indicator_elems = () => [button_playbackrate, button_latency, button_health, button_current, msg_current, button_estimation];
    let last_place_check = 0;

    /** Coloca os indicadores ao lado do selo AO VIVO, ou flutuando no vídeo se ele estiver escondido. */
    function place_indicators(force = false) {
        const now = Date.now();
        if (!force && now - last_place_check < 1000) return;
        last_place_check = now;
        const found = find_badge_area();
        if (found) {
            if (!buttons_attached(found.area)) {
                let prev = undefined;
                for (const elem of [found.badge, ...indicator_elems()].reverse()) {
                    found.area.insertBefore(elem, prev);
                    prev = elem;
                }
            }
            floating_box.remove();
        } else if (player) {
            if (floating_box.parentNode !== player) player.appendChild(floating_box);
            floating_box.style.display = 'flex';
            for (const elem of indicator_elems()) if (elem.parentNode !== floating_box) floating_box.appendChild(elem);
            floating_box.style.opacity = player.classList.contains('ytp-autohide') ? '0' : '1';
        }
    }

    // YT AdBlock: diagnóstico periódico para o app nativo (Safari) — o que o motor vê do player.
    let last_diag = 0;
    function maybe_push_diag(now, settings, st, latency, health, progress) {
        if (now - last_diag < 10000) return;
        last_diag = now;
        const v = video_instance();
        let ranges = [];
        try {
            for (let i = 0; v && i < v.buffered.length; i++) ranges.push([+v.buffered.start(i).toFixed(1), +v.buffered.end(i).toFixed(1)]);
        } catch { ranges = null; }
        const detail = {
            kind: 'tick',
            video: (() => { try { return { isLive: player.getVideoData().isLive === true }; } catch { return null; } })(),   // sem id: fica só o necessário
            latency: isFinite(latency) ? +latency.toFixed(2) : null,
            health: isFinite(health) ? +health.toFixed(2) : null,
            appliedRate: applied_rate(),
            videoRate: v ? v.playbackRate : null,
            playerRate: caps && caps.getRate ? player.getPlaybackRate() : null,
            controller: controller && controller.getState ? controller.getState() : null,
            band: controller_band,
            minCushion: min_cushion,
            brakeAllowed: brake_allowed(),
            settings: { enabled: settings.enabled, auto: settings.auto, bufferTarget: settings.bufferTarget, band: settings.band, skip: settings.skip },
            session: session_stats ? session_stats.snapshot() : null,
            progress: progress ? { isAtLiveHead: progress.isAtLiveHead, current: progress.current, seekableEnd: progress.seekableEnd, ingestionLatency: isFinite(progress.ingestionTime) && progress.ingestionTime > 1e9 ? +(Date.now() / 1000 - progress.ingestionTime).toFixed(2) : null } : null,
            statsLatency: st ? st.live_latency_secs : null,
            userDvr: user_dvr,
            stats: st ? { live_mode: st.live_mode, bandwidth_kbps: st.bandwidth_kbps, resolution: st.resolution, codecs: st.codecs, latency_style: st.live_latency_style } : null,
            media: v ? { src: String(v.currentSrc || '').split(':')[0], paused: v.paused, readyState: v.readyState, currentTime: +v.currentTime.toFixed(1), buffered: ranges } : null,
            env: { mse: typeof MediaSource !== 'undefined', mms: typeof window.ManagedMediaSource !== 'undefined', hidden: document.hidden },
            indicators: floating_box.isConnected ? 'flutuando' : (button_playbackrate.isConnected ? 'no selo' : 'fora da página'),
        };
        document.dispatchEvent(new CustomEvent('_ytab_diag', { detail: JSON.stringify(detail) }));
    }

    function detect_and_attach() {
        player = document.getElementById("movie_player");
        if (!player) return false;

        const v = video_instance();
        if (!v) return false;

        // Probe the private API surface once per attach and clear any prior
        // degraded state so a new stream/page gets a fresh chance.
        caps = probe_caps(player);
        engine_degraded = false;
        tick_errors = 0;

        // Fresh stream, fresh controller state: EMAs/hysteresis measured on the
        // previous live must not steer the first seconds of this one.
        // (applied_rate is kept — apply_playback_rate's divergence logic already
        // handles whatever rate the new player starts at.) The variant is chosen
        // from the settings we have so far; load_settings re-syncs if they change.
        controller = make_controller(current_settings);
        controller_band = !!(current_settings && current_settings.band);
        controller_center = current_settings ? current_settings.centerBuffer : null;
        seekableEnds = [];

        // Fresh stream, fresh telemetry: the sample log and the session counters
        // describe THIS live only (mirrors the controller reset above).
        sample_log = sampleLogFactory ? sampleLogFactory() : null;
        session_stats = sessionStatsFactory ? sessionStatsFactory() : null;

        // The stall watchdog counts buffering events for THIS stream (a mode too
        // aggressive for this connection). Reset the count on a fresh stream, or a
        // stall on the previous live would combine with one here into a spurious
        // "switch to a calmer mode" offer. The nag cooldown (stall_cooldown_until)
        // is intentionally kept — don't re-offer while channel-surfing right after
        // a dismissal.
        stall_times = [];
        last_stall = 0;
        user_dvr = false;          // YT AdBlock: live nova começa no ao vivo
        last_position = null;
        paused_at = 0;
        min_cushion = 0;
        min_cushion_checked_at = 0;
        rate_ignored = 0;
        rate_ignored_until = 0;

        if (bound_video !== v) {
            // Detach the previous <video>'s listeners before binding the new one,
            // so the old element can be garbage-collected after a live→live
            // navigation instead of being pinned by the closure (PR #17). The
            // `ratechange` listener was dropped entirely — nothing consumes it.
            if (bound_video) {
                bound_video.removeEventListener('waiting', on_video_waiting);
                bound_video.removeEventListener('seeking', on_video_seeking);
                bound_video.removeEventListener('timeupdate', on_engine_tick);
                bound_video.removeEventListener('pause', on_video_pause);
                bound_video.removeEventListener('play', on_video_play);
            }
            v.addEventListener('waiting', on_video_waiting);
            v.addEventListener('seeking', on_video_seeking);    // YT AdBlock: detecta DVR do usuário
            v.addEventListener('timeupdate', on_engine_tick);   // background-proof tick driver
            v.addEventListener('pause', on_video_pause);        // YT AdBlock: pausa do usuário = DVR
            v.addEventListener('play', on_video_play);
            bound_video = v;
        }

        place_indicators(true);

        dispatch_video_meta();   // player is up + getVideoData ready → tell the theme
        document.dispatchEvent(new CustomEvent('_live_catch_up_init'));
        return true;
    }

    const FAST_DETECT_MS = 500;
    const SLOW_DETECT_MS = 5000;
    const FAST_DETECT_ATTEMPTS = 40;   // ~20s of fast polling, then back off

    function stop_detection() {
        clearInterval(detect_interval);
        detect_interval = null;
    }

    // Poll fast right after (re)load/navigation, when the player bar is about
    // to appear. Most frames (VOD pages, playerless iframes) never get a live
    // player, so after FAST_DETECT_ATTEMPTS we drop to a slow probe instead of
    // polling at 500ms forever — still catching pages that only *become* a live
    // later (premieres / scheduled streams) without any navigation event.
    function start_detection(fast = true) {
        stop_detection();
        if (detect_and_attach()) return;   // ready right now
        let attempts = 0;
        detect_interval = setInterval(() => {
            // Also refresh the theme's view of the current video even when the
            // live badge isn't found (non-live pages, miniplayer) so it can
            // deactivate — or stay active while a Brazil live plays minimized.
            dispatch_video_meta();
            if (detect_and_attach()) stop_detection();
            else if (fast && ++attempts >= FAST_DETECT_ATTEMPTS) start_detection(false);
        }, fast ? FAST_DETECT_MS : SLOW_DETECT_MS);
    }

    start_detection();
    document.dispatchEvent(new CustomEvent('_ytab_diag', { detail: JSON.stringify({
        kind: 'engine-loaded', page: /^\/(watch|embed|live|shorts)\b/.exec(location.pathname)?.[1] || (/\/live$/.test(location.pathname) ? 'channel-live' : 'other'), ua: navigator.userAgent.slice(0, 160),
        env: { mse: typeof MediaSource !== 'undefined', mms: typeof window.ManagedMediaSource !== 'undefined' },
        factories: { controller: !!classicFactory, band: !!bandFactory, rate: !!rateFactory, telemetry: !!sampleLogFactory },
    }) }));

    // SPA navigation: re-attach (idempotent) so indicators/catch-up survive
    // moving between lives without a full page reload.
    document.addEventListener('yt-navigate-finish', () => start_detection(true));
})();
