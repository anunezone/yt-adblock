// Ponte entre a extensão (mundo isolado) e o motor de atraso (mundo da página, engine.js).
// Adaptado do content.js do ZeroDelay v1.5.0 (https://github.com/joaogfc/ZeroDelay,
// GPL-3.0-or-later). YT AdBlock:
//   - sem doação, sem memória por canal e sem import() dinâmico (settings.js vem antes no manifest);
//   - configurações vão como texto JSON (atravessa mundos com segurança no Safari);
//   - reenvia as configurações a cada 30 s: é o "sinal de vida" que o motor usa para parar
//     sozinho se a extensão for desligada/atualizada;
//   - repassa o diagnóstico do motor (_ytab_diag) para o background → app nativo (Safari);
//   - plano B: se o navegador não rodou os scripts da página, injeta via <script>.
'use strict';
(() => {
    const api = globalThis.browser || globalThis.chrome;
    const S = globalThis.YTLatencySettings;
    if (!api || !S) return;
    if (/^\/live_chat/.test(location.pathname)) return;   // o chat da live não tem player

    // Depois de uma atualização/desligamento, este script antigo continua vivo nas abas abertas
    // e qualquer chamada à API da extensão falha: nesse estado ficamos quietos.
    const alive = () => { try { return Boolean(api.runtime && api.runtime.id); } catch { return false; } };

    // ---------------------------------------------------------- plano B
    // Os scripts do motor rodam no mundo da página pelo manifest ("world": "MAIN"); cada um marca
    // o <html>. Sem a marca, injeta na ordem certa (async=false preserva a ordem).
    const ENGINE_FILES = ['latency/controller.js', 'latency/telemetry.js', 'latency/rate-applier.js', 'latency/engine.js'];
    function ensureEngine() {
        const html = document.documentElement;
        if (!html || html.hasAttribute('data-ytadblock-live')) return;
        for (const file of ENGINE_FILES) {
            try {
                const s = document.createElement('script');
                s.src = api.runtime.getURL(file);
                s.async = false;
                s.onload = () => s.remove();
                (document.head || html).appendChild(s);
            } catch { /* sem DOM ainda */ }
        }
    }
    ensureEngine();

    // ---------------------------------------------------- configurações
    function sendSettings(settings) {
        document.dispatchEvent(new CustomEvent('_live_catch_up_load_settings', { detail: JSON.stringify(settings) }));
    }
    function loadSettings() {
        if (!alive()) { clearInterval(heartbeat); return; }
        try {
            api.storage.local.get(S.KEYS).then((data) => sendSettings(S.resolve(data))).catch(() => {});
        } catch { /* contexto invalidado */ }
    }

    let heartbeat = setInterval(loadSettings, 30000);
    api.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && S.KEYS.some((k) => k in changes)) loadSettings();
    });

    // O motor avisa quando achou o player; aí mandamos as configurações.
    document.addEventListener('_live_catch_up_init', loadSettings);
    loadSettings();

    // ------------------------------------------------ motor → extensão
    const detailOf = (e) => {
        const d = e.detail;
        if (typeof d !== 'string') return d;
        try { return JSON.parse(d); } catch { return null; }
    };

    // Atraso no ícone da barra (opcional).
    document.addEventListener('_zd_badge', (e) => {
        if (!alive()) return;
        const d = detailOf(e);
        const text = typeof d === 'string' ? d : (d && typeof d.text === 'string' ? d.text : '');
        try { api.runtime.sendMessage({ type: 'zd-badge', text }).catch?.(() => {}); } catch { /* sem contexto */ }
    });

    // Travou 2x em pouco tempo: guarda uma sugestão de modo mais calmo para o popup mostrar.
    document.addEventListener('_live_catch_up_stall', () => {
        if (!alive()) return;
        try { api.storage.local.set({ lat_stallHint: Date.now() }); } catch { /* sem contexto */ }
    });

    // Diagnóstico → background → app nativo (Safari).
    document.addEventListener('_ytab_diag', (e) => {
        if (!alive()) return;
        const data = detailOf(e);
        if (!data) return;
        data.frame = window.top === window ? 'top' : 'iframe';
        try { api.runtime.sendMessage({ type: 'ytadblock:diag', data }).catch?.(() => {}); } catch { /* sem contexto */ }
    });

    // ------------------------------------------------ popup → motor
    // Pedido de diagnóstico: só o frame com a live responde (o motor fica calado nos outros).
    function relayDiagnostics(sendResponse) {
        let settled = false;
        const finish = (payload) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('_zd_diag_response', onResponse);
            try { sendResponse(payload); } catch { /* popup fechou */ }
        };
        const onResponse = (e) => { const d = detailOf(e); if (d && d.ok) finish(d); };
        document.addEventListener('_zd_diag_response', onResponse);
        document.dispatchEvent(new CustomEvent('_zd_diag_request'));
        setTimeout(() => {
            if (settled) return;
            settled = true;
            document.removeEventListener('_zd_diag_response', onResponse);
        }, 800);
        return true;   // resposta assíncrona
    }

    api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg?.type === 'go-live') document.dispatchEvent(new CustomEvent('_live_catch_up_go_live'));
        else if (msg?.type === 'zd-diagnostics') return relayDiagnostics(sendResponse);
        return undefined;
    });
})();
