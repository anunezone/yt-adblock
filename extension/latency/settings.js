// Configurações do redutor de atraso — modos e valores adaptados do ZeroDelay v1.5.0
// (https://github.com/joaogfc/ZeroDelay, GPL-3.0-or-later; common.js).
//
// YT AdBlock: as chaves ficam com o prefixo "lat_" porque "enabled" já é o liga/desliga do
// bloqueador de anúncios. `resolve()` devolve o objeto no formato que o motor espera
// (enabled, playbackRate, bufferTarget, auto, skip, skipThreathold, band, centerBuffer, show*).
//
// Script clássico, carregado no content script (mundo isolado) e no popup:
// expõe globalThis.YTLatencySettings. Em Node (testes), module.exports.
'use strict';
(function () {
    const PREFIX = 'lat_';

    // Motor: nome da configuração → [padrão, mínimo, máximo, passo] (números) ou padrão (booleanos)
    const SPEC = {
        enabled: true,
        playbackRate: [1.25, 1.05, 16.0, 0.05],
        showPlaybackRate: true,
        showLatency: true,
        showHealth: true,
        showEstimation: false,
        showCurrent: false,
        showBadge: false,
        bufferTarget: [6.0, 2.0, 15.0, 0.5],
        auto: true,
        skip: true,
        skipThreathold: [30.0, 1.0, 999999.0, 1.0],   // (a grafia "Threathold" é a do motor)
        band: false,
        centerBuffer: [3.0, 1.0, 6.0, 0.5],
    };
    const NAMES = Object.keys(SPEC);
    const KEYS = NAMES.map((n) => PREFIX + n);

    // Todo modo é um conjunto de valores; o modo ativo é deduzido deles (deriveMode).
    // "personalizado" não grava centerBuffer: o controle deslizante é dono desse valor.
    const presets = {
        off: { enabled: false, skip: false, band: false },
        auto: { enabled: true, playbackRate: 1.25, auto: true, skip: true, skipThreathold: 30.0, band: false },
        balanced: { enabled: true, playbackRate: 1.25, auto: false, bufferTarget: 4.0, skip: true, skipThreathold: 30.0, band: false },
        aggressive: { enabled: true, playbackRate: 1.25, auto: false, bufferTarget: 3.0, skip: true, skipThreathold: 30.0, band: false },
        extreme: { enabled: true, playbackRate: 1.25, auto: false, bufferTarget: 2.0, skip: true, skipThreathold: 30.0, band: false },
        personalizado: { enabled: true, playbackRate: 1.25, auto: false, band: true, skip: true, skipThreathold: 30.0 },
    };
    const modeOrder = ['off', 'auto', 'balanced', 'aggressive', 'extreme', 'personalizado'];

    // Textos (pt-BR). `live` = quão perto do ao vivo o modo fica (0 = mais buffer, 1 = colado).
    const modeMeta = {
        off: { title: 'Desligado', desc: 'Não mexe na live: o YouTube decide o atraso.' },
        auto: { title: 'Automático', desc: 'Ajusta a folga de buffer à sua conexão. Recomendado.', live: 0.35 },
        balanced: { title: 'Equilibrado', desc: 'Guarda ~4 s de buffer. Bom para a maioria das conexões.', live: 0.5 },
        aggressive: { title: 'Agressivo', desc: 'Guarda ~3 s de buffer. Mais perto do ao vivo; pede internet boa.', live: 0.7 },
        extreme: { title: 'Extremo', desc: 'Guarda ~2 s de buffer (nunca menos que um trecho da live). O mais perto possível; pode travar em internet instável.', live: 0.9 },
        personalizado: { title: 'Personalizado', desc: 'Você escolhe quanto buffer guardar; desacelera um pouco para recompor quando falta.' },
    };

    function normalize(v, fallback) {
        const n = typeof v === 'number' ? v : parseFloat(v);
        return Number.isFinite(n) ? n : fallback;
    }
    function limit(v, [def, min, max, step]) {
        const n = Math.min(max, Math.max(min, normalize(v, def)));
        return Number((Math.round(n / step) * step).toFixed(4));
    }

    /** Lê as chaves "lat_*" do storage e devolve as configurações do motor (com padrões e limites). */
    function resolve(data) {
        const d = data || {};
        const out = {};
        for (const name of NAMES) {
            const spec = SPEC[name];
            const raw = d[PREFIX + name];
            out[name] = Array.isArray(spec) ? limit(raw, spec) : (typeof raw === 'boolean' ? raw : spec);
        }
        return out;
    }

    /** Qual modo está ativo, deduzido dos valores; "custom" se nenhum bate. */
    function deriveMode(data) {
        const r = resolve(data);
        const eq = (a, b) => Math.abs(a - b) < 0.001;
        for (const name of modeOrder) {
            const ok = Object.entries(presets[name]).every(([k, v]) => (typeof v === 'number' ? eq(r[k], v) : r[k] === v));
            if (ok) return name;
        }
        return 'custom';
    }

    /** O que gravar no storage para ativar um modo (ou um valor solto). */
    function writesFor(values) {
        const out = {};
        for (const [k, v] of Object.entries(values)) out[PREFIX + k] = v;
        return out;
    }
    const presetWrites = (name) => writesFor(presets[name] || presets.auto);

    /**
     * Migração das versões anteriores do YT AdBlock: "lowLatency" (liga/desliga do redutor
     * antigo) vira o modo Automático ou Desligado. Devolve { set, remove } para o storage.
     */
    function migrate(data) {
        const d = data || {};
        const set = {};
        const remove = [];
        if ('lowLatency' in d) {
            if (!(PREFIX + 'enabled' in d)) Object.assign(set, presetWrites(d.lowLatency === false ? 'off' : 'auto'));
            remove.push('lowLatency');
        }
        if ('latencyMode' in d) remove.push('latencyMode');
        return { set, remove };
    }

    const api = { PREFIX, KEYS, NAMES, SPEC, presets, modeOrder, modeMeta, resolve, deriveMode, writesFor, presetWrites, migrate };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof globalThis !== 'undefined') globalThis.YTLatencySettings = api;
}());
