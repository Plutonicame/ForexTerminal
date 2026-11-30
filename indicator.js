'use strict';

/**
 * indicator.js
 * Fenêtre « Indicator » : deux graphiques (dessinés en SVG, couleurs réglables dans Thèmes) au-dessus du graphique VIX.
 *   1. Force des devises : reprise de l'indicateur Pine « Macro & Currency Dashboard »
 *      (variation des 8 devises depuis l'ouverture de la semaine, dimanche 23 h heure de Paris).
 *      Données : table fx_strength (robot fx-strength-bot, Yahoo Finance).
 *   3. Carte thermique TradingView (widget « stock heatmap ») avec filtre d'indice : S&P 500 par défaut, Nasdaq 100,
 *      DAX (identifiants dans HEAT_INDEX ci-dessous).
 *   2. Courbe des taux américains : 14 échéances, de 1 mois à 30 ans.
 *      Données : table yield_curve (robot yields-bot, source U.S. Department of the Treasury).
 */
(function () {
  const PANEL_ID = 'tab-indicator';
  const FX_POLL_MS = 60 * 1000;
  const YC_POLL_MS = 10 * 60 * 1000;
  const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'CHF', 'AUD', 'NZD'];
  const TENORS = ['1 Mo', '1.5 Mo', '2 Mo', '3 Mo', '4 Mo', '6 Mo', '1 Yr', '2 Yr', '3 Yr', '5 Yr', '7 Yr', '10 Yr', '20 Yr', '30 Yr'];
  const NS = 'http://www.w3.org/2000/svg';
  const DAY = 86400;

  let fxData = null;
  let ycData = null;
  const hidden = new Set();
  let wrapFx = null;
  const fxInsts = [];
  let wrapYc = null;
  let wrapHm = null;
  let hmMounted = null;
  // S&P 500, Nasdaq 100 et DAX : vrai widget TradingView (« dataSource »). Euro Stoxx 50, CAC 40 et Nikkei 225 (own: true) : le widget
  // gratuit les refuse (il affiche le S&P 500), on dessine donc une copie de la carte TradingView (données : edge function heatmap-data).
  const HEAT_INDEX = [
    { id: 'SPX500', label: 'S&P 500' },
    { id: 'NASDAQ100', label: 'Nasdaq 100' },
    { id: 'SX5E', label: 'Euro Stoxx 50', own: true },
    { id: 'DAX', label: 'DAX' },
    { id: 'NI225', label: 'Nikkei 225', own: true },
    { id: 'CAC40', label: 'CAC 40', own: true },
  ];
  // Période affichée dans les carrés (pourcentage de hausse/baisse) : champ « blockColor » du widget
  const HEAT_PERIOD = [
    { id: 'change', label: 'Jour' },
    { id: 'Perf.W', label: 'Semaine' },
    { id: 'Perf.1M', label: 'Mois' },
  ];
  let hmPer = 'change';
  try { const v = localStorage.getItem('fxt-indicator-heat-per'); if (HEAT_PERIOD.some((x) => x.id === v)) hmPer = v; } catch (e) { /* ignoré */ }
  let hmSel = 'SPX500';
  try { const v = localStorage.getItem('fxt-indicator-heat'); if (HEAT_INDEX.some((x) => x.id === v)) hmSel = v; } catch (e) { /* stockage indisponible */ }
  let busyFx = false;
  let busyYc = false;

  try { JSON.parse(localStorage.getItem('fxt-indicator-hidden') || '[]').forEach((c) => hidden.add(c)); } catch (e) { /* stockage indisponible */ }
  function saveHidden() { try { localStorage.setItem('fxt-indicator-hidden', JSON.stringify([...hidden])); } catch (e) { /* ignoré */ } }

  const cssVar = (n, d, el) => { try { return getComputedStyle(el || document.documentElement).getPropertyValue(n).trim() || d; } catch (e) { return d; } };
  function svg(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach((k) => n.setAttribute(k, attrs[k]));
    if (parent) parent.appendChild(n);
    return n;
  }
  function el(tag, cls, html, parent) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    if (parent) parent.appendChild(n);
    return n;
  }
  function fmt(v, d) { return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d); }
  function niceStep(range, target) {
    const raw = range / target;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / pow;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
  }
  function parisTime(sec, opts) {
    return new Date(sec * 1000).toLocaleString('fr-FR', Object.assign({ timeZone: 'Europe/Paris' }, opts));
  }

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  async function client() {
    if (!window.Auth || !window.Auth.isConfigured()) return null;
    const c = window.Auth.getClient();
    if (!c) return null;
    try { if (!(await window.Auth.getSession())) return null; } catch (e) { return null; }
    return c;
  }

  /* ---------------- Construction de la page ---------------- */
  function build() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel || panel.querySelector('.fxs-wrap')) return;
    wrapFx = el('div', 'fxs-wrap');
    wrapFx.innerHTML = `
      <div class="speeches-toolbar">
        <span class="speeches-toolbar-title">Force des devises</span>
        <span class="speeches-toolbar-info" data-fxs-info>Depuis l'ouverture de la semaine (dimanche 23 h) · molette ou glisser pour zoomer</span>
      </div>
      <div class="fxs-legend" data-fxs-legend></div>
      <div class="fxs-chart" data-fxs-chart><p class="ind-empty">Chargement…</p></div>`;
    wrapYc = el('div', 'yc-wrap');
    wrapYc.innerHTML = `
      <div class="speeches-toolbar">
        <span class="speeches-toolbar-title">Courbe des taux américains</span>
        <span class="speeches-toolbar-info" data-yc-info>Trésor américain · de 1 mois à 30 ans</span>
      </div>
      <div class="yc-chart" data-yc-chart><p class="ind-empty">Chargement…</p></div>`;
    wrapHm = el('div', 'hm-wrap');
    wrapHm.innerHTML = `
      <div class="speeches-toolbar">
        <span class="speeches-toolbar-title">Carte thermique</span>
        <select class="hm-select" data-hm-select aria-label="Indice de la carte thermique">${HEAT_INDEX.map((x) => `<option value="${x.id}"${x.id === hmSel ? ' selected' : ''}>${x.label}</option>`).join('')}</select>
        <select class="hm-select" data-hm-period aria-label="Période de la variation">${HEAT_PERIOD.map((x) => `<option value="${x.id}"${x.id === hmPer ? ' selected' : ''}>${x.label}</option>`).join('')}</select>
      </div>
      <div class="hm-chart" data-hm-chart></div>`;
    panel.insertBefore(wrapYc, panel.firstChild);
    panel.insertBefore(wrapFx, panel.firstChild);
    panel.appendChild(wrapHm);
    wrapHm.querySelector('[data-hm-select]').addEventListener('change', (ev) => {
      hmSel = ev.target.value;
      hmView.k = 1; hmView.x = 0; hmView.y = 0;
      try { localStorage.setItem('fxt-indicator-heat', hmSel); } catch (e) { /* ignoré */ }
      mountHeat();
    });
    wrapHm.querySelector('[data-hm-period]').addEventListener('change', (ev) => {
      hmPer = ev.target.value;
      try { localStorage.setItem('fxt-indicator-heat-per', hmPer); } catch (e) { /* ignoré */ }
      mountHeat();
    });

    const inst = newFxInst(wrapFx, false);
    if (window.ResizeObserver) {
      let t = null;
      new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => { if (!panel.hidden) { renderFx(inst); renderYc(); renderHeat(); } }, 120); }).observe(panel);
    }
  }

  /* ---------------- Carte thermique (widget TradingView) ---------------- */
  function mountHeatWidget() {
    if (!wrapHm) return;
    const box = wrapHm.querySelector('[data-hm-chart]');
    const sig = hmSel + '|' + hmPer;
    if (hmMounted === sig && box.firstChild) return;
    hmMounted = sig;
    box.innerHTML = '<div class="tradingview-widget-container" style="height:100%;width:100%"><div class="tradingview-widget-container__widget" style="height:100%;width:100%"></div></div>';
    const sc = document.createElement('script');
    sc.src = 'https://s3.tradingview.com/external-embedding/embed-widget-stock-heatmap.js';
    sc.async = true;
    sc.text = JSON.stringify({
      exchanges: [], dataSource: hmSel, grouping: 'sector', blockSize: 'market_cap_basic', blockColor: hmPer,
      locale: 'fr', symbolUrl: '', colorTheme: 'dark', hasTopBar: false, isDataSetEnabled: false, isZoomEnabled: true,
      hasSymbolTooltip: true, isMonoSize: false, width: '100%', height: '100%',
    });
    box.firstChild.appendChild(sc);
  }


  /* ---- Copie de la carte thermique TradingView pour les indices refusés par le widget ---- */
  const hmData = {};
  let hmBusy = false;
  const hmView = { k: 1, x: 0, y: 0 }; // zoom de la carte copiée (k = facteur, x/y = décalage en px)
  const HM_SCALE = { change: 3, 'Perf.W': 6, 'Perf.1M': 12 };
  const HM_FIELD = { change: 'd1', 'Perf.W': 'w', 'Perf.1M': 'm' };
  const HM_STOPS = ['m3', 'm2', 'm1', 'z', 'p1', 'p2', 'p3'];

  const HM_SEC_FR = {
    'Electronic Technology': 'Technologie électronique', 'Technology Services': 'Services technologiques', 'Finance': 'Finance',
    'Health Technology': 'Technologie de la santé', 'Producer Manufacturing': 'Producteurs-fabricants', 'Energy Minerals': 'Minéraux énergétiques',
    'Utilities': 'Services publics', 'Transportation': 'Transports', 'Consumer Durables': 'Biens de consommation durables',
    'Retail Trade': 'Commerce de détail', 'Consumer Non-Durables': 'Produits de consommation non durables', 'Consumer Services': 'Services au consommateur',
    'Process Industries': 'Industries de transformation', 'Commercial Services': 'Services commerciaux', 'Communications': 'Communications',
    'Distribution Services': 'Services de distribution', 'Health Services': 'Services de santé', 'Industrial Services': 'Services industriels',
    'Non-Energy Minerals': 'Minéraux non énergétiques', 'Miscellaneous': 'Divers',
  };

  function squarify(items, x, y, w, h) {
    const out = [];
    const total = items.reduce((a, b) => a + b.v, 0);
    if (!total || w <= 0 || h <= 0) return out;
    const scale = (w * h) / total;
    let rest = items.map((i) => ({ i, a: i.v * scale }));
    let cx = x; let cy = y; let cw = w; let ch = h;
    const worst = (row, side) => {
      const sum = row.reduce((p, r) => p + r.a, 0);
      const mx = Math.max(...row.map((r) => r.a)); const mn = Math.min(...row.map((r) => r.a));
      return Math.max((side * side * mx) / (sum * sum), (sum * sum) / (side * side * mn));
    };
    while (rest.length) {
      const side = Math.min(cw, ch);
      const row = [rest[0]];
      let k = 1;
      while (k < rest.length && worst(row.concat(rest[k]), side) <= worst(row, side)) { row.push(rest[k]); k++; }
      const sum = row.reduce((p, r) => p + r.a, 0);
      if (cw >= ch) {
        const rw = sum / ch; let yy = cy;
        row.forEach((r) => { const rh = r.a / rw; out.push({ item: r.i, x: cx, y: yy, w: rw, h: rh }); yy += rh; });
        cx += rw; cw -= rw;
      } else {
        const rh = sum / cw; let xx = cx;
        row.forEach((r) => { const rw = r.a / rh; out.push({ item: r.i, x: xx, y: cy, w: rw, h: rh }); xx += rw; });
        cy += rh; ch -= rh;
      }
      rest = rest.slice(row.length);
    }
    return out;
  }

  // Échelle de couleurs : 7 paliers (−3 % … +3 % pour le jour), interpolation entre deux paliers voisins
  function hmColor(p, scale) {
    if (p == null || !isFinite(p)) return 'var(--hm-c-z)';
    const t = Math.max(-1, Math.min(1, p / scale)) * 3; // −3 … +3
    const lo = Math.floor(t); const hi = Math.ceil(t);
    const name = (n) => 'var(--hm-c-' + HM_STOPS[n + 3] + ')';
    if (lo === hi) return name(lo);
    return `color-mix(in srgb, ${name(hi)} ${Math.round((t - lo) * 100)}%, ${name(lo)})`;
  }
  const hmFmt = (p) => (p == null || !isFinite(p) ? '–' : (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p).toFixed(2).replace('.', ',') + '%');
  const hmCap = (v) => (v >= 1e12 ? (v / 1e12).toFixed(2) + ' T' : v >= 1e9 ? (v / 1e9).toFixed(2) + ' B' : (v / 1e6).toFixed(2) + ' M');
  const hmCapShort = (v) => (v >= 1e12 ? (v / 1e12).toFixed(2).replace('.', ',') + 'T' : v >= 1e9 ? (v / 1e9).toFixed(2).replace('.', ',') + 'B' : (v / 1e6).toFixed(2).replace('.', ',') + 'M');
  const hmLogo = (r) => (r.logo ? `https://s3-symbol-logo.tradingview.com/${encodeURIComponent(r.logo)}--big.svg` : '');

  function hmLegend(scale) {
    const steps = [-3, -2, -1, 0, 1, 2, 3].map((n) => {
      const v = (n * scale) / 3;
      const t = (v < 0 ? '−' : '') + Math.abs(Number.isInteger(v) ? v : +v.toFixed(1)) + '%';
      return `<span class="hm-leg-step">${t}<i style="background:var(--hm-c-${HM_STOPS[n + 3]})"></i></span>`;
    }).join('');
    return `<div class="hm-legend">${steps}</div>`;
  }

  function renderHeatOwn() {
    if (!wrapHm) return;
    const box = wrapHm.querySelector('[data-hm-chart]');
    const d = hmData[hmSel];
    if (!d) return;
    const stage = box.querySelector('.hm-stage');
    if (!stage) return;
    const leg = box.querySelector('.hm-legend-host');
    if (leg) leg.innerHTML = hmLegend(HM_SCALE[hmPer]);
    const W = stage.clientWidth; const H = stage.clientHeight;
    if (W < 50 || H < 50) return;
    const key = HM_FIELD[hmPer]; const scale = HM_SCALE[hmPer];
    const bySec = new Map();
    d.rows.forEach((r) => { const k = r.sec || 'Autres'; if (!bySec.has(k)) bySec.set(k, { name: k, v: 0, rows: [] }); const g = bySec.get(k); g.v += r.cap; g.rows.push({ ...r, v: r.cap }); });
    const secs = [...bySec.values()].sort((a, b) => b.v - a.v);
    const HEAD = 20;
    let html = '';
    let secIdx = 0;
    const K = hmView.k; const VX = hmView.x; const VY = hmView.y;
    squarify(secs, 0, 0, W * K, H * K).forEach(({ item: g, x: gx, y: gy, w, h }) => {
      const x = gx + VX; const y = gy + VY;
      if (x > W + 4 || y > H + 4 || x + w < -4 || y + h < -4) { secIdx++; return; }
      const hh = h > 50 && w > 50 ? HEAD : 0;
      const si = secIdx++;
      html += `<div class="hm-sec" data-s="${si}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">${hh ? `<span class="hm-sec-name">${esc(HM_SEC_FR[g.name] || g.name)} ›</span>` : ''}</div>`;
      g.rows.sort((a, b) => b.v - a.v);
      squarify(g.rows, x + 1, y + hh + 1, w - 2, h - hh - 2).forEach(({ item: r, x: rx, y: ry, w: rw, h: rh }) => {
        if (rx > W + 2 || ry > H + 2 || rx + rw < -2 || ry + rh < -2) return;
        const p = r[key];
        const fm = Math.min(rw, rh);
        const cx0 = Math.max(rx, 0); const cy0 = Math.max(ry, 0);
        const cw = Math.min(rx + rw, W) - cx0; const ch = Math.min(ry + rh, H) - cy0;
        if (cw < 2 || ch < 2) return;
        const m = Math.min(fm, cw, ch);
        const ls = Math.max(14, Math.min(96, m * 0.36));
        const fs = Math.max(10, Math.min(34, m / 5.2));
        const logo = r.logo ? `<img class="hm-logo" src="${hmLogo(r)}" alt="" style="width:${ls}px;height:${ls}px" loading="lazy" onerror="this.remove()">` : '';
        let label = '';
        if (cw > 52 && ch > 64) label = `${logo}<b style="font-size:${fs}px">${esc(r.n)}</b><i style="font-size:${Math.max(10, fs * 0.9)}px">${hmFmt(p)}</i>`;
        else if (cw > 44 && ch > 40) label = `${r.logo ? `<img class="hm-logo" src="${hmLogo(r)}" alt="" style="width:${Math.min(ls, 22)}px;height:${Math.min(ls, 22)}px" loading="lazy" onerror="this.remove()">` : ''}<b style="font-size:10px">${esc(r.n)}</b><i style="font-size:10px">${hmFmt(p)}</i>`;
        else if (cw > 20 && ch > 20) label = r.logo ? `<img class="hm-logo" src="${hmLogo(r)}" alt="" style="width:${Math.min(ls, 16)}px;height:${Math.min(ls, 16)}px;margin:0" loading="lazy" onerror="this.remove()">` : '';
        html += `<div class="hm-cell" data-i="${esc(r.t)}" data-s="${si}" style="left:${cx0}px;top:${cy0}px;width:${cw}px;height:${ch}px;background:${hmColor(p, scale)}">${label}</div>`;
      });
    });
    stage.innerHTML = html;
    const info = wrapHm.querySelector('[data-hm-info]');
    if (info) info.textContent = '';
  }

  function bindHeatTip(box) {
    if (box.dataset.tipBound) return;
    box.dataset.tipBound = '1';
    let timer = null; let tip = null; let hotCell = null; let hotSec = null;
    const hide = () => {
      clearTimeout(timer);
      if (tip) { tip.remove(); tip = null; }
      if (hotCell) { hotCell.classList.remove('hm-cell--hot'); hotCell = null; }
      if (hotSec) { hotSec.classList.remove('hm-sec--hot'); hotSec = null; }
    };
    box.addEventListener('pointerover', (ev) => {
      const c = ev.target.closest('.hm-cell'); if (!c) return;
      if (c === hotCell) return;
      hide();
      hotCell = c; c.classList.add('hm-cell--hot');
      hotSec = box.querySelector(`.hm-sec[data-s="${c.dataset.s}"]`); if (hotSec) hotSec.classList.add('hm-sec--hot');
      timer = setTimeout(() => {
        const d = hmData[hmSel]; if (!d) return;
        const r = d.rows.find((x) => x.t === c.dataset.i); if (!r) return;
        const p = r[HM_FIELD[hmPer]];
        const lab = hmPer === 'change' ? 'CHANGEMENT 1D, %' : hmPer === 'Perf.W' ? 'CHANGEMENT 1S, %' : 'CHANGEMENT 1M, %';
        const sq = p >= 0 ? 'var(--hm-c-p3)' : 'var(--hm-c-m3)';
        tip = document.createElement('div');
        tip.className = 'hm-tip';
        tip.innerHTML = `<div class="hm-tip-id">${r.logo ? `<img src="${hmLogo(r)}" alt="" onerror="this.remove()">` : ''}<b>${esc(r.n)}</b></div>
          <div class="hm-tip-col"><b>${r.px != null ? Number(r.px).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '–'}</b><span>PRIX</span></div>
          <div class="hm-tip-col"><b><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>${hmCapShort(r.cap)}</b><span>CAPITALISATION BOURSIÈRE</span></div>
          <div class="hm-tip-col"><b><svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true"><rect x="0" y="0" width="6" height="6" fill="${sq}"/><rect x="8" y="0" width="6" height="6" fill="${sq}" opacity=".6"/><rect x="0" y="8" width="6" height="6" fill="${sq}" opacity=".6"/><rect x="8" y="8" width="6" height="6" fill="${sq}"/></svg>${hmFmt(p)}</b><span>${lab}</span></div>`;
        box.appendChild(tip);
      }, 500);
    });
    box.addEventListener('pointerout', (ev) => { if (ev.target.closest('.hm-cell')) hide(); });
    box.addEventListener('pointerleave', hide);
  }

  function hmClamp() {
    const st = wrapHm.querySelector('.hm-stage');
    if (!st) return;
    const W = st.clientWidth; const H = st.clientHeight;
    hmView.k = Math.max(1, Math.min(14, hmView.k));
    hmView.x = Math.min(0, Math.max(W - W * hmView.k, hmView.x));
    hmView.y = Math.min(0, Math.max(H - H * hmView.k, hmView.y));
  }
  let hmRaf = 0;
  function hmRedraw() { if (hmRaf) return; hmRaf = requestAnimationFrame(() => { hmRaf = 0; hmClamp(); renderHeatOwn(); }); }
  function hmZoomAt(factor, mx, my) {
    const k0 = hmView.k; const k1 = Math.max(1, Math.min(14, k0 * factor));
    if (k1 === k0) return;
    hmView.x = mx - (mx - hmView.x) * (k1 / k0);
    hmView.y = my - (my - hmView.y) * (k1 / k0);
    hmView.k = k1;
    hmRedraw();
  }
  function bindHeatZoom(box) {
    if (box.dataset.zoomBound) return;
    box.dataset.zoomBound = '1';
    const stage = () => box.querySelector('.hm-stage');
    box.addEventListener('wheel', (ev) => {
      const st = stage(); if (!st || !st.contains(ev.target)) return;
      ev.preventDefault();
      const r = st.getBoundingClientRect();
      hmZoomAt(ev.deltaY < 0 ? 1.25 : 0.8, ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });
    box.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-z]'); if (!b) return;
      const st = stage(); const W = st.clientWidth; const H = st.clientHeight;
      if (b.dataset.z === 'reset') { hmView.k = 1; hmView.x = 0; hmView.y = 0; hmRedraw(); return; }
      hmZoomAt(b.dataset.z === 'in' ? 1.5 : 1 / 1.5, W / 2, H / 2);
    });
    // glisser pour se déplacer (souris ou doigt)
    let drag = null;
    box.addEventListener('pointerdown', (ev) => {
      const st = stage(); if (!st || !st.contains(ev.target) || ev.button > 0 || hmView.k <= 1) return;
      drag = { x: ev.clientX, y: ev.clientY, vx: hmView.x, vy: hmView.y };
      st.classList.add('hm-grab');
    });
    window.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      hmView.x = drag.vx + (ev.clientX - drag.x); hmView.y = drag.vy + (ev.clientY - drag.y);
      hmRedraw();
    });
    window.addEventListener('pointerup', () => { if (drag) { drag = null; const st = stage(); if (st) st.classList.remove('hm-grab'); } });
  }

  async function mountHeatOwn(force) {
    const box = wrapHm.querySelector('[data-hm-chart]');
    if (!box.querySelector('.hm-stage')) box.innerHTML = '<div class="hm-stage"></div><div class="hm-zoom"><button type="button" data-z="in" aria-label="Zoom avant">+</button><button type="button" data-z="out" aria-label="Zoom arrière">−</button><button type="button" data-z="reset" aria-label="Tout afficher">⤢</button></div><div class="hm-legend-host"></div>';
    bindHeatTip(box);
    bindHeatZoom(box);
    const id = hmSel; const cached = hmData[id];
    if (cached) renderHeatOwn(); else box.querySelector('.hm-stage').innerHTML = '<p class="ind-empty">Chargement…</p>';
    if (cached && !force && Date.now() - cached.loaded < 120000) return;
    if (hmBusy) return;
    hmBusy = true;
    try {
      const c = await client();
      if (!c) return;
      const { data, error } = await c.functions.invoke('heatmap-data', { body: { index: id } });
      if (error || !data || !data.ok) throw new Error((data && data.error) || (error && error.message) || 'indisponible');
      hmData[id] = { rows: data.rows, at: data.at, loaded: Date.now() };
      if (id === hmSel) renderHeatOwn();
    } catch (e) {
      if (!hmData[id]) { const st = box.querySelector('.hm-stage'); if (st) st.innerHTML = `<p class="ind-empty">Carte indisponible (${esc(e && e.message || e)}).</p>`; }
    } finally { hmBusy = false; if (id !== hmSel && isOwn(hmSel)) mountHeatOwn(); }
  }

  const isOwn = (id) => HEAT_INDEX.some((x) => x.id === id && x.own);
  let hmKind = null;
  function mountHeat(force) {
    if (!wrapHm) return;
    const own = isOwn(hmSel);
    const box = wrapHm.querySelector('[data-hm-chart]');
    if (hmKind !== own) { box.innerHTML = ''; hmMounted = null; hmKind = own; delete box.dataset.tipBound; }
    box.classList.toggle('hm-chart--own', own);
    if (own) mountHeatOwn(force); else mountHeatWidget();
  }
  function renderHeat() { if (isOwn(hmSel)) renderHeatOwn(); }

  /* ---------------- Force des devises ---------------- */
  function newFxInst(wrap, compact) {
    const inst = { wrap, view: null, compact, pick: null };
    fxInsts.push(inst);
    wrap.querySelector('[data-fxs-legend]').addEventListener('click', (event) => {
      if (event.target.closest('[data-fxs-reset]')) { inst.view = null; renderFx(inst); return; }
      const b = event.target.closest('[data-cur]');
      if (!b) return;
      const c = b.dataset.cur;
      if (inst.pick) { // page d'une devise : sélection propre à ce graphique (une devise au départ, les autres pour comparer)
        if (inst.pick.has(c)) { if (inst.pick.size > 1) inst.pick.delete(c); } else inst.pick.add(c);
        renderFx(inst); return;
      }
      if (hidden.has(c)) hidden.delete(c); else hidden.add(c);
      saveHidden();
      renderFx();
    });
    return inst;
  }

  /* Instance réduite (fenêtre Overwatch) */
  function mountFx(host, only) {
    if (!host || host.querySelector('.fxs-wrap')) return;
    const w = el('div', 'fxs-wrap fxs-wrap--mini');
    w.innerHTML = `
      <div class="speeches-toolbar"><span class="speeches-toolbar-title">Force des devises</span></div>
      <div class="fxs-legend" data-fxs-legend></div>
      <div class="fxs-chart" data-fxs-chart><p class="ind-empty">Chargement…</p></div>`;
    host.appendChild(w);
    const inst = newFxInst(w, true);
    if (only) { inst.pick = new Set([only]); w.__pick = inst.pick; } // page d'une devise : seule cette courbe est tracée
    if (window.ResizeObserver) { let t = null; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => renderFx(inst), 150); }).observe(host); }
    if (fxData) renderFx(inst);
    loadFx();
    return inst;
  }

  function renderLegend(inst) {
    const wrapFx = inst.wrap;
    const box = wrapFx.querySelector('[data-fxs-legend]');
    const s = fxData && fxData.series;
    const n = s && s.t ? s.t.length : 0;
    box.innerHTML = CURRENCIES.map((c) => {
      const last = n && s[c] ? s[c][n - 1] : null;
      const off = wrapFx.__pick ? !wrapFx.__pick.has(c) : hidden.has(c);
      return `<button type="button" class="fxs-chip${off ? ' is-off' : ''}" data-cur="${c}" aria-pressed="${off ? 'false' : 'true'}" style="--chip:var(--fxs-${c.toLowerCase()})"><span class="fxs-dot"></span><span class="fxs-cur">${c}</span><span class="fxs-val">${last == null ? '' : fmt(last, 2) + '%'}</span></button>`;
    }).join('') + '<button type="button" class="fxs-reset" data-fxs-reset title="Replacer le graphique (tout afficher)" aria-label="Replacer le graphique"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg></button>';
  }

  function renderFx(inst) {
    if (!inst) { fxInsts.forEach(renderFx); return; }
    const wrapFx = inst.wrap;
    if (!wrapFx || !wrapFx.isConnected) return;
    renderLegend(inst);
    const host = wrapFx.querySelector('[data-fxs-chart]');
    const s = fxData && fxData.series;
    if (!s || !s.t || s.t.length < 2) {
      host.innerHTML = '<p class="ind-empty">Pas encore de données cette semaine (le marché ouvre dimanche à 23 h, heure de Paris).</p>';
      return;
    }
    const W = Math.max(inst.compact ? 200 : 320, host.clientWidth || 800);
    const H = inst.compact ? Math.max(260, host.clientHeight || 300) : (W < 560 ? 450 : 570);
    const axisRight = !!inst.pick; // page d'une devise : échelle des % à droite, étirable à la souris (comme TradingView)
    const axisLeft = !axisRight && !inst.compact; // fenêtre Indicateur : même échelle étirable, sur le bord gauche
    const m = axisRight ? { l: 14, r: 56, t: 14, b: 28 } : { l: 52, r: 14, t: 14, b: 28 };
    const ws = Math.floor(new Date(fxData.week_start).getTime() / 1000);
    const fx0 = ws; const fx1 = ws + 5 * DAY;
    if (inst.view && (inst.view.ws !== ws || inst.view.b - inst.view.a >= fx1 - fx0 - 60)) inst.view = null;
    const x0 = inst.view ? inst.view.a : fx0; const x1 = inst.view ? inst.view.b : fx1;
    // courbes rebasées : chaque devise part de 0 au bord gauche de la zone visible
    const T = s.t;
    const valAt = (arr, t) => {
      if (t <= T[0]) return arr[0];
      if (t >= T[T.length - 1]) return arr[T.length - 1];
      let a = 0; let b = T.length - 1;
      while (b - a > 1) { const mid = (a + b) >> 1; if (T[mid] <= t) a = mid; else b = mid; }
      return arr[a] + (arr[b] - arr[a]) * ((t - T[a]) / ((T[b] - T[a]) || 1));
    };
    const shown = inst.pick ? CURRENCIES.filter((c) => inst.pick.has(c) && s[c]) : CURRENCIES.filter((c) => !hidden.has(c) && s[c]);
    const vis = {};
    let nvis = 0;
    shown.forEach((c) => {
      const base = inst.view ? valAt(s[c], x0) : 0;
      const pts = [];
      if (inst.view && x0 >= T[0] && x0 <= T[T.length - 1]) pts.push([x0, 0]);
      for (let i = 0; i < T.length; i++) if (T[i] >= x0 && T[i] <= x1) pts.push([T[i], s[c][i] - base]);
      vis[c] = pts; nvis = Math.max(nvis, pts.length);
    });
    if (inst.view) wrapFx.querySelectorAll('.fxs-chip').forEach((chip) => {
      const pts = vis[chip.dataset.cur]; const v = chip.querySelector('.fxs-val');
      if (pts && pts.length && v) v.textContent = fmt(pts[pts.length - 1][1], 2) + '%';
    });
    if (nvis < 2) { inst.view = null; host.innerHTML = '<p class="ind-empty">Aucune donnée dans cette zone (double-clique pour tout afficher).</p>'; return; }
    let lo = 0; let hi = 0;
    shown.forEach((c) => vis[c].forEach((p) => { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }));
    if (hi - lo < 0.2) { hi = Math.max(hi, 0.1); lo = Math.min(lo, -0.1); }
    const pad = (hi - lo) * (inst.compact ? 0.03 : 0.08); lo -= pad; hi += pad;
    if ((axisRight || axisLeft) && inst.yz && inst.yz !== 1) { const mid = (hi + lo) / 2; const half = ((hi - lo) / 2) * inst.yz; lo = mid - half; hi = mid + half; }
    const step = niceStep(hi - lo, 6);
    // Overwatch : l'axe colle aux données (pas d'arrondi au repère suivant)
    const y0 = inst.compact ? lo : Math.floor(lo / step) * step; const y1 = inst.compact ? hi : Math.ceil(hi / step) * step;
    const X = (t) => m.l + ((t - x0) / (x1 - x0)) * (W - m.l - m.r);
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);

    host.innerHTML = '';
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Force des devises depuis l\'ouverture de la semaine' }, host);
    const grid = cssVar('--fxs-grid', '#2a2a2a', host); const txt = cssVar('--fxs-text', '#9a9a9a', host); const zero = cssVar('--fxs-zero', '#e6e6e6', host);
    for (let v = inst.compact ? Math.ceil(y0 / step - 1e-9) * step : y0; v <= (inst.compact ? y1 + 1e-9 : y1 + step / 2); v += step) {
      const y = Y(v);
      svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, stroke: grid, 'stroke-width': 1 }, root);
      const t = svg('text', { x: axisRight ? W - m.r + 8 : m.l - 8, y: y + 4, 'text-anchor': axisRight ? 'start' : 'end', fill: txt, 'font-size': 11, 'font-family': 'var(--mono)' }, root);
      t.textContent = v.toFixed(step < 0.1 ? 2 : 1) + '%';
    }
    // repères de jours : lundi 00 h à vendredi 00 h (heure de Paris)
    for (let d = 1; d <= 5; d++) {
      const t = fx0 + 3600 + (d - 1) * DAY;
      if (t > x1) break;
      if (t < x0) continue;
      const x = X(t);
      svg('line', { x1: x, x2: x, y1: m.t, y2: H - m.b, stroke: grid, 'stroke-width': 1, 'stroke-dasharray': '2 4' }, root);
      const lab = svg('text', { x: x + 4, y: H - 9, fill: txt, 'font-size': 11, 'font-family': 'var(--mono)' }, root);
      lab.textContent = parisTime(t + 3600, { weekday: 'short' }).replace('.', '');
    }
    if (inst.view) {
      const lab = svg('text', { x: W - m.r, y: m.t + 10, 'text-anchor': 'end', fill: txt, 'font-size': 10, 'font-family': 'var(--mono)' }, root);
      lab.textContent = 'Zoom · double-clic pour réinitialiser · base 0 = ' + parisTime(x0, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    }
    if (y0 <= 0 && y1 >= 0) svg('line', { x1: m.l, x2: W - m.r, y1: Y(0), y2: Y(0), stroke: zero, 'stroke-width': 1, 'stroke-dasharray': '5 4', opacity: 0.8 }, root);

    shown.forEach((c) => {
      const pts = vis[c].map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
      svg('polyline', { points: pts, fill: 'none', stroke: cssVar('--fxs-' + c.toLowerCase(), '#888', host), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, root);
    });

    // survol : repère vertical + info-bulle
    const cross = svg('line', { y1: m.t, y2: H - m.b, stroke: txt, 'stroke-width': 1, opacity: 0, 'pointer-events': 'none' }, root);
    const tip = el('div', 'ind-tip', '', host);
    tip.hidden = true;
    const overlay = svg('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent' }, root);
    if (axisRight || axisLeft) {
      // échelle verticale (à droite sur la page Devise, à gauche dans la fenêtre Indicateur) : glisser vers le bas = courbes plus plates, vers le haut = plus étirées ; double-clic ou « A » = automatique
      const axis = svg('rect', { x: axisRight ? W - m.r : 0, y: 0, width: axisRight ? m.r : m.l, height: H - m.b, fill: 'transparent', style: 'cursor:ns-resize;touch-action:none' }, root);
      const tt = svg('title', {}, axis); tt.textContent = 'Glisser pour changer l\'échelle verticale · double-clic pour revenir à l\'automatique';
      axis.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        const y0p = ev.clientY; const z0 = inst.yz || 1;
        const move = (e) => { inst.yz = Math.min(8, Math.max(0.15, z0 * Math.exp((e.clientY - y0p) / 160))); renderFx(inst); };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      });
      axis.addEventListener('wheel', (ev) => { ev.preventDefault(); inst.yz = Math.min(8, Math.max(0.15, (inst.yz || 1) * (ev.deltaY < 0 ? 0.9 : 1.1))); renderFx(inst); }, { passive: false });
      axis.addEventListener('dblclick', () => { inst.yz = 1; renderFx(inst); });
      if (inst.yz && Math.abs(inst.yz - 1) > 0.01) {
        const rb = svg('text', { x: axisRight ? W - m.r + 8 : 6, y: H - m.b - 8, fill: txt, 'font-size': 10, 'font-family': 'var(--mono)', style: 'cursor:pointer' }, root);
        rb.textContent = 'AUTO'; rb.addEventListener('click', () => { inst.yz = 1; renderFx(inst); });
      }
    }
    const ref = shown.find((c) => vis[c].length) || shown[0];
    const P = vis[ref] || [];
    function at(ev) {
      if (drag || !P.length) return;
      const r = root.getBoundingClientRect();
      const px = (ev.clientX - r.left) * (W / r.width);
      const t = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
      let a = 0; let b = P.length - 1;
      while (b - a > 1) { const mid = (a + b) >> 1; if (P[mid][0] < t) a = mid; else b = mid; }
      const i = Math.abs(P[a][0] - t) <= Math.abs(P[b][0] - t) ? a : b;
      const x = X(P[i][0]);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('opacity', 0.5);
      const rows = shown.map((c) => [c, vis[c][i] ? vis[c][i][1] : 0]).sort((p, q) => q[1] - p[1]);
      tip.innerHTML = `<b>${parisTime(P[i][0], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</b>` + rows.map(([c, v]) => `<span><i style="background:var(--fxs-${c.toLowerCase()})"></i>${c} <em>${fmt(v, 2)}%</em></span>`).join('');
      tip.hidden = false;
      const hw = host.clientWidth;
      const left = x * (r.width / W);
      tip.style.left = (left + 150 > hw ? left - 150 : left + 12) + 'px';
      tip.style.top = '8px';
    }
    // zoom horizontal uniquement : molette (ancrée sur le curseur) ou glisser pour sélectionner une plage ; double-clic = tout afficher
    const MINSPAN = 1800;
    const tAt = (ev) => { const r = root.getBoundingClientRect(); const px = (ev.clientX - r.left) * (W / r.width); return x0 + Math.min(1, Math.max(0, (px - m.l) / (W - m.l - m.r))) * (x1 - x0); };
    const setView = (a, b) => {
      if (b - a < MINSPAN) { const mid = (a + b) / 2; a = mid - MINSPAN / 2; b = mid + MINSPAN / 2; }
      if (a < fx0) { b += fx0 - a; a = fx0; }
      if (b > fx1) { a -= b - fx1; b = fx1; }
      a = Math.max(fx0, a);
      inst.view = (b - a >= fx1 - fx0 - 60) ? null : { ws, a, b };
      renderFx(inst);
    };
    let drag = null;
    const sel = svg('rect', { y: m.t, height: H - m.t - m.b, fill: txt, opacity: 0, 'pointer-events': 'none' }, root);
    overlay.style.touchAction = 'pan-y';
    overlay.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const t = tAt(ev);
      const k = ev.deltaY < 0 ? 0.8 : 1.25;
      setView(t - (t - x0) * k, t + (x1 - t) * k);
    }, { passive: false });
    overlay.addEventListener('dblclick', () => { inst.view = null; renderFx(inst); });
    overlay.addEventListener('pointerdown', (ev) => {
      if (ev.button > 0) return;
      drag = { px: ev.clientX, t: tAt(ev), moved: false };
      try { overlay.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
    });
    overlay.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      if (Math.abs(ev.clientX - drag.px) > 6) drag.moved = true;
      if (!drag.moved) return;
      tip.hidden = true; cross.setAttribute('opacity', 0);
      const xa = X(Math.min(drag.t, tAt(ev))); const xb = X(Math.max(drag.t, tAt(ev)));
      sel.setAttribute('x', xa); sel.setAttribute('width', Math.max(0, xb - xa)); sel.setAttribute('opacity', 0.18);
    });
    const endDrag = (ev) => {
      if (!drag) return;
      const d = drag; drag = null;
      sel.setAttribute('opacity', 0);
      if (d.moved) { const t = tAt(ev); setView(Math.min(d.t, t), Math.max(d.t, t)); }
    };
    overlay.addEventListener('pointerup', endDrag);
    overlay.addEventListener('pointercancel', () => { drag = null; sel.setAttribute('opacity', 0); });
    overlay.addEventListener('pointermove', at);
    overlay.addEventListener('pointerleave', () => { cross.setAttribute('opacity', 0); tip.hidden = true; });

    const info = wrapFx.querySelector('[data-fxs-info]');
    if (info && fxData.updated_at) info.textContent = `Depuis l'ouverture de la semaine (dimanche 23 h) · mis à jour ${parisTime(Math.floor(new Date(fxData.updated_at).getTime() / 1000), { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
  }

  async function loadFx() {
    if (busyFx) return;
    busyFx = true;
    try {
      const c = await client();
      if (!c || !fxInsts.length) return;
      const { data, error } = await c.from('fx_strength').select('week_start,series,updated_at').eq('id', 'current').limit(1);
      if (error) throw error;
      const row = data && data[0];
      const sig = row ? row.updated_at : '';
      if (row && (!fxData || fxData.updated_at !== sig)) { fxData = row; renderFx(); } else if (!row && !fxData) renderFx();
    } catch (e) { console.warn('indicator.js fx', e); } finally { busyFx = false; }
  }

  /* ---------------- Courbe des taux ---------------- */
  function renderYc() {
    if (!wrapYc) return;
    const host = wrapYc.querySelector('[data-yc-chart]');
    const rows = ycData;
    if (!rows || !rows.length) { host.innerHTML = '<p class="ind-empty">Courbe indisponible pour le moment.</p>'; return; }
    const cur = rows[0].rates; const prev = rows[1] ? rows[1].rates : null;
    const vals = TENORS.map((t) => cur[t]).filter((v) => typeof v === 'number');
    const W = Math.max(320, host.clientWidth || 800);
    const H = W < 560 ? 260 : 300;
    const m = { l: 54, r: 10, t: 12, b: 30 };
    const mn = Math.min.apply(null, vals); const mx = Math.max.apply(null, vals);
    const step = niceStep((mx - mn) + 0.4, 6);
    const y0 = Math.floor((mn - 0.15) / step) * step; const y1 = Math.ceil((mx + 0.1) / step) * step;
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
    host.innerHTML = '';
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Courbe des taux du Trésor américain' }, host);
    const defs = svg('defs', {}, root);
    const g = svg('linearGradient', { id: 'ycGrad', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    svg('stop', { offset: '0%', 'stop-color': cssVar('--yc-bar-top', '#4d94ff') }, g);
    svg('stop', { offset: '100%', 'stop-color': cssVar('--yc-bar-bottom', '#0062d2') }, g);
    const grid = cssVar('--yc-grid', '#2a2a2a'); const txt = cssVar('--yc-text', '#9a9a9a');
    for (let v = y0; v <= y1 + step / 2; v += step) {
      const y = Y(v);
      svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, stroke: grid, 'stroke-width': 1 }, root);
      const t = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', fill: txt, 'font-size': 11, 'font-family': 'var(--mono)' }, root);
      t.textContent = v.toFixed(2) + '%';
    }
    const n = TENORS.length; const slot = (W - m.l - m.r) / n; const bw = Math.min(46, slot * 0.64);
    const tip = el('div', 'ind-tip', '', host); tip.hidden = true;
    TENORS.forEach((t, i) => {
      const v = cur[t]; if (typeof v !== 'number') return;
      const cx = m.l + slot * (i + 0.5); const y = Y(v);
      const bar = svg('rect', { x: cx - bw / 2, y, width: bw, height: Math.max(1, H - m.b - y), rx: 2, fill: 'url(#ycGrad)', class: 'yc-bar' }, root);
      const lab = svg('text', { x: cx, y: H - 10, 'text-anchor': 'middle', fill: txt, 'font-size': slot < 44 ? 9 : 11, 'font-family': 'var(--mono)' }, root);
      lab.textContent = t;
      const show = () => {
        const d = prev && typeof prev[t] === 'number' ? Math.round((v - prev[t]) * 100) : null;
        tip.innerHTML = `<b>${t}</b><span>${v.toFixed(2)}%</span>` + (d == null ? '' : `<span>Veille : ${d >= 0 ? '+' : '−'}${Math.abs(d)} pb</span>`);
        tip.hidden = false;
        const hw = host.clientWidth; const left = cx * (host.clientWidth / W);
        tip.style.left = (left + 140 > hw ? left - 140 : left + 12) + 'px'; tip.style.top = Math.max(4, y * (host.clientHeight / H) - 20) + 'px';
      };
      bar.addEventListener('pointerenter', show); bar.addEventListener('pointerdown', show);
      bar.addEventListener('pointerleave', () => { tip.hidden = true; });
    });
    const info = wrapYc.querySelector('[data-yc-info]');
    if (info) {
      const d = new Date(rows[0].obs_date + 'T12:00:00');
      info.textContent = `Trésor américain · clôture du ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} · de 1 mois à 30 ans`;
    }
  }

  async function loadYc() {
    if (busyYc) return;
    busyYc = true;
    try {
      const c = await client();
      if (!c || !wrapYc) return;
      const { data, error } = await c.from('yield_curve').select('obs_date,rates').order('obs_date', { ascending: false }).limit(2);
      if (error) throw error;
      const sig = (data || []).map((r) => r.obs_date).join('|') + JSON.stringify(data && data[0] ? data[0].rates : '');
      if (sig !== (ycData && ycData.sig)) { ycData = data || []; ycData.sig = sig; renderYc(); }
    } catch (e) { console.warn('indicator.js yc', e); } finally { busyYc = false; }
  }

  /* ---------------- Navigation ---------------- */
  function refresh(tabId) {
    if (tabId && tabId !== PANEL_ID) return;
    build();
    loadFx(); loadYc(); mountHeat();
    setTimeout(() => { renderFx(); renderYc(); }, 60);
  }
  window.Indicator = { refresh, mountFx, reloadFx: loadFx };
  // changement de couleur dans Paramètres > Thème : on redessine les courbes (celles d'Overwatch ont leurs propres couleurs)
  window.addEventListener('fx-theme-changed', () => { fxInsts.forEach((i) => { try { renderFx(i); } catch (e) { /* ignoré */ } }); });

  document.addEventListener('DOMContentLoaded', () => {
    build();
    if (window.Auth) window.Auth.onAuthStateChange((s) => { if (s) { loadFx(); loadYc(); } });
    const visible = () => { const p = document.getElementById(PANEL_ID); return !!p && !p.hidden && !document.hidden; };
    setInterval(() => { if (visible()) loadFx(); }, FX_POLL_MS);
    setInterval(() => { if (visible()) loadYc(); }, YC_POLL_MS);
  });
})();
