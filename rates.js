'use strict';

/**
 * rates.js — « Attentes de taux » (Polymarket) dans la fenêtre « Taux d'intérêt » (un panneau par devise, plus « All »).
 *
 * Données : table Supabase "rate_expectations", remplie par le bot "polymarket-rates"
 * (UNE ligne par devise ET par réunion : réunion de ce mois-ci, puis celle du mois suivant).
 * Des boutons dans le bandeau (« Octobre », « Novembre »...) permettent de passer de l'une à l'autre.
 * Affiche : 4 cases KPI (aucun changement / hausse de 25 pb / baisse de 25 pb / autre = 50 pb ou plus)
 * et un graphique de l'évolution des probabilités ; l'infobulle apparaît au survol (ou au toucher).
 * À droite du graphique (en dessous s'il n'y a pas la place) : 5 barres verticales (baisse 50+, baisse 25, aucun changement,
 * hausse 25, hausse 50+) avec une échelle de 0 à 100 %.
 *
 * RÈGLE TRÈS IMPORTANTE (mise en page, ne pas casser) :
 *  1. Quand la courbe d'historique et le graphique en barres sont CÔTE À CÔTE (écran > 900 px), ils font TOUJOURS la même
 *     hauteur (chartH() sert aux deux : pas d'espace en trop sous l'un ou l'autre).
 *  2. Le graphique en barres prend TOUJOURS un tiers de la largeur (la courbe : deux tiers). Le reste s'adapte tout seul.
 *  3. Écran <= 900 px (vertical / téléphone) : le graphique en barres passe sous la courbe, en pleine largeur.
 * Si Polymarket n'a pas de marché pour la banque, l'onglet l'indique.
 *
 * La section s'insère dans le panneau de la devise, juste après le calendrier, avant les discours.
 * Les couleurs se changent dans style.css (variables --rates-*).
 */
(function () {
  const BANKS = {
    USD: 'Fed', EUR: 'BCE', JPY: 'BoJ', GBP: 'BoE',
    CHF: 'BNS', CAD: 'Banque du Canada', AUD: 'RBA', NZD: 'RBNZ',
  };

  const OUTCOMES = [
    { key: 'none',   label: 'Aucun changement',     css: 'none' },
    { key: 'up25',   label: 'Hausse de 25 pb',      css: 'up' },
    { key: 'down25', label: 'Baisse de 25 pb',      css: 'down' },
    { key: 'other',  label: 'Autre (50 pb ou plus)', css: 'other' },
  ];

  const REFRESH_MS = 60 * 1000; // le bot met les prix à jour chaque minute
  // Les lectures ne tournent que lorsque l'onglet « Analyse par devise » est affiché (économise des requêtes).
  const analyseActive = () => { const t = document.getElementById('tab-rates'); return !t || !t.hidden; };
  const STALE_MS = 2 * 3600 * 1000;

  // rows[devise] = liste des marchés Polymarket (un par réunion), triés par date de réunion :
  // [0] = réunion de ce mois-ci, [1] = réunion du mois suivant...
  let rows = {};
  const selected = {}; // devise -> index de la réunion affichée
  let loaded = false;
  let failed = false;
  let loading = false;

  const fmtMonth = (ms) => {
    const m = new Date(ms).toLocaleDateString('fr-FR', { month: 'long' });
    return m.charAt(0).toUpperCase() + m.slice(1);
  };

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const pct = (v) => (Number.isFinite(v)
    ? v.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %'
    : '—');

  const fmtDay = (ms) => new Date(ms).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const fmtShort = (ms) => new Date(ms).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const fmtDateTime = (ms) => `${fmtShort(ms)} ${fmtTime(ms)}`;

  // -------------------------------------------------------------------------
  // Section dans le panneau d'une devise
  // -------------------------------------------------------------------------
  function ensureSection(code) {
    const panel = document.querySelector(`.currency-panel[data-win="rates"][data-currency="${code}"]`);
    if (!panel) return null;
    let section = panel.querySelector('.rates');
    if (!section) {
      section = document.createElement('div');
      section.className = 'rates';
      section.dataset.code = code;
      // Bouton de choix de la réunion (écouteur unique : la barre est redessinée à chaque mise à jour)
      section.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.rates-meeting-btn[data-idx]');
        if (!btn || btn.disabled) return;
        selected[code] = Number(btn.dataset.idx);
        renderCode(code);
      });
      panel.appendChild(section);
    }
    return section;
  }

  function validPoint(p) {
    return p && Number.isFinite(p.t) && OUTCOMES.every((o) => Number.isFinite(p[o.key]));
  }

  // Variation sur ~24 h pour une issue (en points de pourcentage).
  function delta24(series, key) {
    const last = series[series.length - 1];
    let prev = null;
    for (let i = series.length - 1; i >= 0; i -= 1) {
      if (series[i].t <= last.t - 86400) { prev = series[i]; break; }
    }
    return prev ? last[key] - prev[key] : NaN; // pas 24 h d'historique : on n'affiche pas « sur 24 h »
  }

  function deltaText(d) {
    if (!Number.isFinite(d)) return '';
    if (Math.abs(d) < 0.05) return '= 0,0 pt sur 24 h';
    const sign = d > 0 ? '▲ +' : '▼ −';
    return `${sign}${Math.abs(d).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pt sur 24 h`;
  }

  function renderCode(code) {
    const section = ensureSection(code);
    if (!section) return;
    const bank = BANKS[code];
    const list = rows[code] || [];
    const idx = Math.max(0, Math.min(selected[code] || 0, list.length - 1));
    const row = list[idx];

    // Boutons « mois en cours / mois suivant », comme sur Polymarket.
    // S'il n'y a qu'un marché, le bouton du mois suivant est affiché grisé.
    const meetingToggle = () => {
      if (!list.length) return '';
      const label = (r, i) => {
        const t = Date.parse(r.meeting_at);
        return Number.isFinite(t) ? fmtMonth(t) : (i === 0 ? 'Prochaine réunion' : 'Réunion suivante');
      };
      const btns = list.map((r, i) => `<button type="button" class="rates-meeting-btn${i === idx ? ' is-active' : ''}" data-idx="${i}" aria-pressed="${i === idx}">${esc(label(r, i))}</button>`);
      if (list.length === 1) {
        btns.push('<button type="button" class="rates-meeting-btn" disabled title="Marché de la réunion suivante pas encore disponible sur Polymarket">Réunion suivante</button>');
      }
      return `<div class="rates-meetings" role="group" aria-label="Réunion de la banque centrale">${btns.join('')}</div>`;
    };

    const head = (info) => `
      <div class="rates-toolbar">
        <span class="rates-toolbar-title">Attentes de taux · Polymarket</span>
        ${meetingToggle()}
        <span class="rates-toolbar-info">${esc(info)}</span>
      </div>`;

    if (!loaded || !row) {
      const msg = !loaded
        ? (failed ? 'Impossible de charger les attentes de taux pour le moment.' : 'Chargement…')
        : `Pas de marché Polymarket sur la prochaine réunion de ${bank} pour le moment.`;
      const sig = `empty:${msg}`;
      if (section.dataset.sig === sig) return;
      section.dataset.sig = sig;
      section.innerHTML = `${head(bank)}<p class="rates-empty">${esc(msg)}</p>`;
      return;
    }

    // « données anciennes » dépend de l'heure : il fait partie de la signature, sinon l'alerte n'apparaîtrait jamais si le bot s'arrête
    const updMs0 = Date.parse(row.updated_at);
    const staleNow = Number.isFinite(updMs0) && Date.now() - updMs0 > STALE_MS;
    const sig = `${idx}/${list.length}|${row.event_slug}|${row.updated_at}|${staleNow ? 'stale' : 'ok'}`;
    if (section.dataset.sig === sig) return;
    // Pendant qu'on survole le graphique, on ne le redessine pas (l'infobulle resterait coupée) :
    // la mise à jour est appliquée dès que le curseur le quitte.
    const liveChart = section.querySelector('.rates-chart');
    if (liveChart && liveChart._hover) { section._pending = true; return; }
    section.dataset.sig = sig;

    const cur = row.current || {};
    const series = (Array.isArray(row.series) ? row.series : []).filter(validPoint);
    const updMs = Date.parse(row.updated_at);
    const stale = Number.isFinite(updMs) && Date.now() - updMs > STALE_MS;
    const endMs = Date.parse(row.meeting_at);
    const volume = Number(row.volume);
    const info = [
      bank,
      Number.isFinite(updMs) ? `mis à jour à ${fmtTime(updMs)}` : '',
      stale ? '⚠ données anciennes' : '',
    ].filter(Boolean).join(' · ');

    const kpis = OUTCOMES.map((o) => {
      const v = Number(cur[o.key]);
      let sub = series.length > 1 ? deltaText(delta24(series, o.key)) : '';
      if (o.key === 'other' && Number.isFinite(Number(cur.otherUp)) && Number.isFinite(Number(cur.otherDown))) {
        sub = `Hausse ${pct(Number(cur.otherUp))} · Baisse ${pct(Number(cur.otherDown))}`;
      }
      return `
        <div class="rates-kpi rates-kpi--${o.css}">
          <span class="rates-kpi-label">${esc(o.label)}</span>
          <span class="rates-kpi-value">${pct(v)}</span>
          <span class="rates-kpi-sub">${esc(sub)}</span>
        </div>`;
    }).join('');

    const legend = OUTCOMES.map((o) => `<span class="rates-legend-item"><i class="rates-dot rates-dot--${o.css}"></i>${esc(o.label)}</span>`).join('');
    const sub = [
      'Probabilité par issue',
      Number.isFinite(endMs) ? `échéance ${fmtDay(endMs)}` : '',
      Number.isFinite(volume) && volume > 0 ? `volume ${volume.toLocaleString('fr-FR', { notation: 'compact', maximumFractionDigits: 1 })} $` : '',
    ].filter(Boolean).join(' · ');

    section.innerHTML = `
      ${head(info)}
      <div class="rates-kpis">${kpis}</div>
      <div class="rates-chart-card">
        <div class="rates-chart-head">
          <div class="rates-chart-titles">
            <h3 class="rates-chart-title">${esc(row.event_title)}</h3>
            <span class="rates-chart-sub">${esc(sub)}</span>
          </div>
          ${/^https:\/\//i.test(row.event_url || '') ? `<a class="rates-link" href="${esc(row.event_url)}" target="_blank" rel="noopener noreferrer">Voir sur Polymarket</a>` : ''}
        </div>
        <div class="rates-chart-body">
          <div class="rates-chart-main">
            <div class="rates-chart"></div>
            <div class="rates-legend">${legend}</div>
          </div>
          <div class="rates-bars">
            <h4 class="rates-bars-title">Attentes par issue · maintenant</h4>
            <div class="rates-bars-host"></div>
          </div>
        </div>
      </div>`;
    if (section._ro) section._ro.disconnect();
    if (section._ro2) section._ro2.disconnect();
    section._ro = setupChart(section.querySelector('.rates-chart'), series);
    section._ro2 = setupBars(section.querySelector('.rates-bars-host'), cur);
  }

  // Graphique en barres verticales : les 5 issues, de gauche à droite : baisse 50+, baisse 25, aucun changement, hausse 25, hausse 50+.
  // Échelle de 0 % (en bas) à 100 % (en haut).
  const BAR_COLS = [
    { key: 'otherDown', css: 'other', l1: 'Baisse', l2: '50+ pb' },
    { key: 'down25', css: 'down', l1: 'Baisse', l2: '25 pb' },
    { key: 'none', css: 'none', l1: 'Aucun', l2: 'changement' },
    { key: 'up25', css: 'up', l1: 'Hausse', l2: '25 pb' },
    { key: 'otherUp', css: 'other', l1: 'Hausse', l2: '50+ pb' },
  ];
  // Même hauteur pour la courbe et le graphique en barres (côte à côte : sinon l'un dépasserait l'autre)
  function chartH(w) { return (w < 520 && window.innerWidth <= 900) ? 230 : 280; }

  function setupBars(host, cur) {
    if (!host) return null;
    const draw = () => {
      const w = Math.floor(host.clientWidth);
      if (w < 80) return;
      host._w = w;
      host.innerHTML = barsSvg(cur, w, chartH(w));
    };
    let ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(() => { if (Math.floor(host.clientWidth) !== host._w) draw(); });
      ro.observe(host);
    }
    draw();
    return ro;
  }

  function barsSvg(cur, W, H) {
    const ml = 42; const mr = 12; const mt = 12; const mb = 40;
    const pw = W - ml - mr; const ph = H - mt - mb;
    const y = (v) => mt + ph - (Math.max(0, Math.min(100, v)) / 100) * ph;
    const slot = pw / BAR_COLS.length; const bw = Math.min(56, slot * 0.62);
    let grid = '';
    [0, 25, 50, 75, 100].forEach((t) => {
      grid += `<line class="rates-grid" x1="${ml}" x2="${W - mr}" y1="${y(t)}" y2="${y(t)}"/><text class="rates-axis" x="${ml - 6}" y="${y(t) + 3}" text-anchor="end">${t} %</text>`;
    });
    const bars = BAR_COLS.map((c, i) => {
      const raw = Number(cur[c.key]);
      const v = Number.isFinite(raw) ? raw : 0;
      const cx = ml + slot * i + slot / 2;
      const top = y(v); const h = Math.max(v > 0 ? 1.5 : 0, y(0) - top);
      return `<g><rect class="rates-bar rates-bar--${c.css}" x="${cx - bw / 2}" y="${y(0) - h}" width="${bw}" height="${h}" rx="2"><title>${esc(c.l1 + ' ' + c.l2)} : ${pct(raw)}</title></rect>
        <text class="rates-bar-val" x="${cx}" y="${y(0) - h - 4}" text-anchor="middle">${Number.isFinite(raw) ? raw.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'}</text>
        <text class="rates-axis" x="${cx}" y="${H - mb + 13}" text-anchor="middle">${esc(c.l1)}</text>
        <text class="rates-axis" x="${cx}" y="${H - mb + 24}" text-anchor="middle">${esc(c.l2)}</text></g>`;
    }).join('');
    return `<svg class="rates-bars-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Probabilités par issue (0 à 100 %)">${grid}${bars}</svg>`;
  }

  function renderAll() {
    Object.keys(BANKS).forEach(renderCode);
    miniHosts.forEach(renderMini);
  }

  // Grille réduite (fenêtre Overwatch) : par devise, l'issue la plus probable + variation sur 24 h
  const miniHosts = [];
  const MINI_ORDER = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'];
  function renderMini(host) {
    if (!host.isConnected) return;
    const body = host.querySelector('[data-rates-grid]');
    if (!body) return;
    body.innerHTML = MINI_ORDER.map((code) => {
      const row = (rows[code] || [])[0];
      const cur = row && row.current;
      let main = '';
      if (!loaded) main = failed ? 'Indisponible' : 'Chargement…';
      else if (!row || !cur) main = 'Pas de marché';
      let css = 'none'; let sub = '';
      if (!main) {
        const best = OUTCOMES.reduce((b, o) => (Number(cur[o.key]) > Number(cur[b.key]) ? o : b), OUTCOMES[0]);
        css = best.css;
        main = `${best.label} <b>${pct(Number(cur[best.key]))}</b>`;
        const series = (Array.isArray(row.series) ? row.series : []).filter(validPoint);
        sub = series.length > 1 ? deltaText(delta24(series, best.key)) : '';
      }
      return `<button type="button" class="ow-rate rates-kpi rates-kpi--${css}" data-ow-rate="${code}" title="Ouvrir Taux d'intérêt ${code}">
        <span class="rates-kpi-label">${code}</span>
        <span class="ow-rate-main">${main}</span>
        <span class="rates-kpi-sub">${esc(sub)}</span>
      </button>`;
    }).join('');
  }
  function mountGrid(host) {
    if (!host || host.querySelector('[data-rates-grid]')) return;
    host.innerHTML = '<div class="speeches-toolbar"><span class="speeches-toolbar-title">Taux d\'intérêt</span></div><div class="ow-rates-grid" data-rates-grid></div>';
    miniHosts.push(host);
    host.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-ow-rate]');
      if (!b) return;
      const t = document.querySelector('.menu-tab[data-tab="tab-rates"]');
      if (t) t.click();
      if (window.FXWindows) window.FXWindows.select('rates', b.dataset.owRate);
      if (window.Overwatch && window.Overwatch.arm) window.Overwatch.arm();
    });
    renderMini(host);
    loadRates();
  }

  // -------------------------------------------------------------------------
  // Graphique (SVG) + infobulle au survol
  // -------------------------------------------------------------------------
  function setupChart(host, series) {
    if (series.length < 2) {
      host.innerHTML = '<p class="rates-empty">Historique insuffisant pour tracer le graphique.</p>';
      return null;
    }
    host._series = series;
    const draw = () => {
      const w = Math.floor(host.clientWidth);
      if (w < 80) return; // panneau masqué : on redessinera quand il devient visible
      host._w = w;
      paint(host);
    };
    let ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(() => { if (Math.floor(host.clientWidth) !== host._w) draw(); });
      ro.observe(host);
    }
    draw();
    return ro;
  }

  function paint(host) {
    const series = host._series;
    const W = host._w;
    const H = chartH(W);
    const ml = 42, mr = 12, mt = 12, mb = 26;
    const pw = W - ml - mr;
    const ph = H - mt - mb;
    const t0 = series[0].t;
    const t1 = series[series.length - 1].t;
    const span = Math.max(1, t1 - t0);
    const x = (t) => ml + ((t - t0) / span) * pw;
    const y = (v) => mt + (1 - Math.max(0, Math.min(100, v)) / 100) * ph;

    let grid = '';
    [0, 25, 50, 75, 100].forEach((v) => {
      grid += `<line class="rates-grid" x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}"/>` +
        `<text class="rates-axis" x="${ml - 6}" y="${y(v) + 3}" text-anchor="end">${v} %</text>`;
    });

    const showDays = span > 2 * 86400;
    let xticks = '';
    for (let i = 0; i < 5; i += 1) {
      const t = t0 + (span * i) / 4;
      const label = showDays ? fmtShort(t * 1000) : fmtTime(t * 1000);
      const anchor = i === 0 ? 'start' : i === 4 ? 'end' : 'middle';
      xticks += `<text class="rates-axis" x="${x(t)}" y="${H - 8}" text-anchor="${anchor}">${label}</text>`;
    }

    const lines = OUTCOMES.map((o) => {
      const d = series.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p[o.key]).toFixed(1)}`).join('');
      return `<path class="rates-line rates-line--${o.css}" d="${d}"/>`;
    }).join('');

    const dots = OUTCOMES.map((o) => `<circle class="rates-hdot rates-hdot--${o.css}" r="4" cx="0" cy="0" visibility="hidden" data-k="${o.key}"/>`).join('');

    host.innerHTML = `
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Évolution des probabilités">
        ${grid}${xticks}${lines}
        <line class="rates-cursor" x1="0" x2="0" y1="${mt}" y2="${mt + ph}" visibility="hidden"/>
        ${dots}
        <rect class="rates-hit" x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="transparent"/>
      </svg>
      <div class="rates-tooltip" hidden></div>`;

    const svg = host.querySelector('svg');
    const cursor = host.querySelector('.rates-cursor');
    const tip = host.querySelector('.rates-tooltip');
    const hdots = Array.from(host.querySelectorAll('.rates-hdot'));

    host._hover = false;
    const hide = () => {
      host._hover = false;
      const sec = host.closest('.rates');
      if (sec && sec._pending) { sec._pending = false; renderCode(sec.dataset.code); }
      cursor.setAttribute('visibility', 'hidden');
      hdots.forEach((c) => c.setAttribute('visibility', 'hidden'));
      tip.hidden = true;
    };

    const show = (ev) => {
      host._hover = true;
      const rect = svg.getBoundingClientRect();
      const px = Math.max(ml, Math.min(W - mr, ev.clientX - rect.left));
      const t = t0 + ((px - ml) / pw) * span;
      // point le plus proche (recherche dichotomique)
      let lo = 0, hi = series.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (series[mid].t <= t) lo = mid; else hi = mid;
      }
      const p = Math.abs(series[lo].t - t) <= Math.abs(series[hi].t - t) ? series[lo] : series[hi];
      const cx = x(p.t);
      cursor.setAttribute('x1', cx);
      cursor.setAttribute('x2', cx);
      cursor.setAttribute('visibility', 'visible');
      hdots.forEach((c) => {
        c.setAttribute('cx', cx);
        c.setAttribute('cy', y(p[c.dataset.k]));
        c.setAttribute('visibility', 'visible');
      });
      tip.innerHTML = `<div class="rates-tip-date">${esc(fmtDateTime(p.t * 1000))}</div>` +
        OUTCOMES.map((o) => `<div class="rates-tip-row"><span><i class="rates-dot rates-dot--${o.css}"></i>${esc(o.label)}</span><b>${pct(p[o.key])}</b></div>`).join('');
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const left = cx + 14 + tw > W ? cx - 14 - tw : cx + 14;
      tip.style.left = `${Math.max(4, left)}px`;
      tip.style.top = `${mt + 4}px`;
    };

    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('pointercancel', hide);
  }

  // -------------------------------------------------------------------------
  // Lecture dans Supabase
  // -------------------------------------------------------------------------
  async function loadRates() {
    if (loading) return;
    const client = window.Auth && window.Auth.getClient ? window.Auth.getClient() : null;
    if (!client) return;
    loading = true;
    try {
      const { data, error } = await client.from('rate_expectations').select('*');
      if (error) throw error;
      rows = {};
      // Les réunions déjà passées (plus d'une demi-journée) ne sont jamais affichées.
      const minMs = Date.now() - 12 * 3600 * 1000;
      (data || []).forEach((r) => {
        const t = Date.parse(r.meeting_at);
        if (Number.isFinite(t) && t < minMs) return;
        (rows[r.currency] = rows[r.currency] || []).push(r);
      });
      Object.values(rows).forEach((list) => list.sort((a, b) => {
        const ta = Date.parse(a.meeting_at);
        const tb = Date.parse(b.meeting_at);
        return (Number.isFinite(ta) ? ta : Infinity) - (Number.isFinite(tb) ? tb : Infinity);
      }));
      loaded = true;
      failed = false;
    } catch (err) {
      console.error('[FX-RATES] Lecture impossible :', err);
      if (!loaded) failed = true;
    } finally {
      loading = false;
      renderAll();
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    renderAll(); // « Chargement… » en attendant la lecture
    if (window.Auth) window.Auth.onAuthStateChange((session) => { if (session) loadRates(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && analyseActive()) loadRates(); });
    setInterval(() => { if (!document.hidden && analyseActive()) loadRates(); }, REFRESH_MS);
  });

  window.Rates = { reload: loadRates, mountGrid };
})();
