'use strict';

/**
 * yields.js — fenêtre « Rendement » (Market Analyse) : rendements des obligations d'État de chaque devise.
 *   - Onglets All / USD / EUR / ... (fenêtre à devises, voir windows.js).
 *   - Par devise : graphique en courbes (style TradingView, comme les graphiques de Market Watch : échelle à droite, croix de
 *     visée, étiquettes de prix et de date, molette = zoom, glisser = déplacer) avec une courbe de couleur différente par
 *     échéance (1 mois, 3 mois, 6 mois, 1 an, 2 ans, 5 ans, 7 ans, 10 ans, 20 ans, 30 ans), puis EN DESSOUS le graphique en
 *     bâtons des rendements par échéance (comme la courbe des taux américains de la fenêtre Indicator).
 *   - Les échéances se cochent / décochent avec les pastilles au-dessus du graphique (comme la force des devises).
 * Écran très large (>= 1700 px) : courbes à gauche et bâtons à droite, côte à côte, même hauteur ; sinon bâtons sous les courbes.
 * Données : table bond_yields (robot bond-yields-bot : Trésor US, BCE, Banque d'Angleterre, ministère des Finances du Japon,
 * Banque du Canada). AUD, NZD et CHF : pas de source gratuite accessible pour l'instant (message affiché).
 */
(function () {
  const WIN = 'yields';
  const PANEL_ID = 'tab-yields';
  const POLL_MS = 10 * 60 * 1000;
  const CODES = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'];
  const NAMES = {
    USD: 'Trésor américain', EUR: 'Zone euro (courbe AAA, BCE)', JPY: 'Japon (JGB)', GBP: 'Royaume-Uni (gilts)',
    CHF: 'Suisse', CAD: 'Canada', AUD: 'Australie', NZD: 'Nouvelle-Zélande',
  };
  const TENORS = ['1M', '3M', '6M', '1Y', '2Y', '5Y', '7Y', '10Y', '20Y', '30Y'];
  const LABEL = { '1M': '1 mois', '3M': '3 mois', '6M': '6 mois', '1Y': '1 an', '2Y': '2 ans', '5Y': '5 ans', '7Y': '7 ans', '10Y': '10 ans', '20Y': '20 ans', '30Y': '30 ans' };
  const SHORT = { '1M': '1 Mo', '3M': '3 Mo', '6M': '6 Mo', '1Y': '1 An', '2Y': '2 Ans', '5Y': '5 Ans', '7Y': '7 Ans', '10Y': '10 Ans', '20Y': '20 Ans', '30Y': '30 Ans' };
  const COLORS = {
    '1M': '#9aa0a6', '3M': '#7e57c2', '6M': '#29b6f6', '1Y': '#26c6da', '2Y': '#66bb6a',
    '5Y': '#d4e157', '7Y': '#ffca28', '10Y': '#ff7043', '20Y': '#ec407a', '30Y': '#ab47bc',
  };
  const RANGES = [{ l: '1M', d: 30 }, { l: '3M', d: 91 }, { l: '6M', d: 182 }, { l: '1A', d: 365 }, { l: '2A', d: 730 }, { l: 'Tout', d: 0 }];
  const DEFAULT_RANGE = 365;
  const SIDE_MIN = 1700; // largeur d'écran à partir de laquelle courbes et bâtons sont côte à côte (écrans ultra larges)
  const AXIS_W = 62; const AXIS_H = 26;
  const LS_HIDDEN = 'fxt-yields-hidden';
  const DAY = 86400000;
  const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

  const rows = {};       // devise -> { tenors, d (jours depuis 1970), ds (dates ISO), y, source, updated_at }
  const panels = {};     // devise -> { el, row, hidden:Set, line, barsHost, ... }
  let loaded = false; let failed = false; let busy = false; let lastLoad = 0; let toolbarBuilt = false;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
  const cssVar = (n, d) => { try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d; } catch (e) { return d; } };
  const mono = () => cssVar('--mono', 'ui-monospace, Menlo, Consolas, monospace');
  const fmt = (v, dec) => (Number.isFinite(v) ? v.toFixed(dec == null ? 2 : dec).replace('.', ',') : '—');
  const colorOf = (t) => cssVar('--yl-' + t.toLowerCase(), COLORS[t]);
  const isoOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
  const fmtDate = (day) => { const d = new Date(day * DAY); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

  function loadHidden() {
    try { return JSON.parse(localStorage.getItem(LS_HIDDEN) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveHidden(code, set) {
    try { const all = loadHidden(); all[code] = [...set]; localStorage.setItem(LS_HIDDEN, JSON.stringify(all)); } catch (e) { /* stockage indisponible */ }
  }

  function niceStep(range, n) {
    const raw = Math.max(range, 1e-9) / n;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
  }

  /* ---------- données ---------- */
  function ingest(r) {
    const s = r.series || {};
    const ds = Array.isArray(s.d) ? s.d : [];
    const d = ds.map((x) => Math.floor(Date.parse(x + 'T00:00:00Z') / DAY));
    const y = s.y || {};
    const tenors = TENORS.filter((t) => Array.isArray(y[t]) && (r.tenors || []).includes(t));
    rows[r.currency] = { tenors, d, ds, y, source: r.source || '', updated_at: r.updated_at };
  }

  async function load(force) {
    if (busy) return;
    if (!force && Date.now() - lastLoad < 45 * 1000) return;
    const c = window.Auth && window.Auth.getClient && window.Auth.getClient();
    if (!c) return;
    busy = true;
    try {
      const { data, error } = await c.from('bond_yields').select('currency,source,tenors,series,updated_at');
      if (error) throw error;
      (data || []).forEach(ingest);
      loaded = true; failed = false; lastLoad = Date.now();
    } catch (e) { failed = true; console.warn('yields.js', e); } finally { busy = false; }
    renderAll();
  }

  /* ---------- graphique en courbes (canvas) ---------- */
  function createLine(host, code) {
    const st = { a: 0, b: 1, cross: null, drag: null, w: 0, h: 0, range: DEFAULT_RANGE, fitted: false };
    host.classList.add('fxc', 'yl-line');
    host.innerHTML = '';
    const main = document.createElement('div'); main.className = 'fxc-main';
    const cv = document.createElement('canvas'); cv.className = 'fxc-canvas'; cv.style.touchAction = 'pan-y';
    const legend = document.createElement('div'); legend.className = 'fxc-legend';
    main.append(cv, legend);
    const ranges = document.createElement('div'); ranges.className = 'fxc-ranges';
    ranges.innerHTML = RANGES.map((r) => `<button type="button" class="fxc-btn fxc-rng" data-rng="${r.d}">${r.l}</button>`).join('') + '<span class="fxc-grow"></span><span class="fxc-tz">Clôture quotidienne</span>';
    host.append(main, ranges);
    const ctx = cv.getContext('2d');
    const me = { code, redraw, setRange, fit };

    const P = () => panels[code];
    const rowOf = () => rows[code];
    const visibleTenors = () => { const r = rowOf(); const p = P(); return r ? r.tenors.filter((t) => !p.hidden.has(t)) : []; };
    const pw = () => Math.max(10, st.w - AXIS_W);
    const ph = () => Math.max(10, st.h - AXIS_H);
    const X = (day) => ((day - st.a) / (st.b - st.a)) * pw();
    const dayAt = (x) => st.a + (x / pw()) * (st.b - st.a);

    function bounds() { const r = rowOf(); return r && r.d.length ? [r.d[0], r.d[r.d.length - 1]] : [0, 1]; }
    function setRange(days) {
      const [lo, hi] = bounds();
      st.range = days;
      const pad = Math.max(2, (days ? days : hi - lo) * 0.03);
      st.b = hi + pad;
      st.a = days ? Math.max(lo - pad, hi - days) : lo - pad;
      if (st.b - st.a < 5) st.a = st.b - 5;
      redraw();
    }
    function fit() { if (!st.fitted) { st.fitted = true; setRange(DEFAULT_RANGE); } else redraw(); }

    function yRange() {
      const r = rowOf(); let lo = Infinity; let hi = -Infinity;
      visibleTenors().forEach((t) => {
        const arr = r.y[t];
        for (let i = 0; i < r.d.length; i++) {
          if (r.d[i] < st.a - 1 || r.d[i] > st.b + 1) continue;
          const v = arr[i]; if (v == null) continue;
          if (v < lo) lo = v; if (v > hi) hi = v;
        }
      });
      if (!Number.isFinite(lo)) return null;
      if (hi - lo < 0.05) { hi += 0.05; lo -= 0.05; }
      const pad = (hi - lo) * 0.08;
      return [lo - pad, hi + pad];
    }

    function nearest(day) {
      const r = rowOf(); const d = r.d; if (!d.length) return -1;
      let a = 0; let b = d.length - 1;
      while (b - a > 1) { const m = (a + b) >> 1; if (d[m] < day) a = m; else b = m; }
      return Math.abs(d[a] - day) <= Math.abs(d[b] - day) ? a : b;
    }

    function legendHtml(i) {
      const r = rowOf(); if (!r || !r.d.length) { legend.innerHTML = ''; return; }
      const idx = i == null ? r.d.length - 1 : i;
      const prev = idx > 0 ? idx - 1 : null;
      legend.innerHTML = `<span class="fxc-l-name">${code} · rendements</span><span class="fxc-l-tf">${fmtDate(r.d[idx])}</span>` +
        visibleTenors().map((t) => {
          const v = r.y[t][idx];
          let dv = '';
          if (v != null && prev != null) { for (let k = prev; k >= 0; k--) { const pv = r.y[t][k]; if (pv != null) { const bp = Math.round((v - pv) * 100); dv = ` (${bp >= 0 ? '+' : '−'}${Math.abs(bp)} pb)`; break; } } }
          return `<span><i style="color:${colorOf(t)}">●</i> ${SHORT[t]} <b>${v == null ? '—' : fmt(v)}%</b>${dv}</span>`;
        }).join('');
    }

    function redraw() {
      const r = rowOf(); if (!r) return;
      const W = host.clientWidth; const mh = main.clientHeight;
      if (W < 50 || mh < 50) return;
      const dpr = window.devicePixelRatio || 1;
      st.w = W; st.h = mh;
      cv.width = Math.round(W * dpr); cv.height = Math.round(mh * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bg = cssVar('--mw-chart-bg', '#161616'); const grid = cssVar('--mw-grid', '#2a2a2a'); const txt = cssVar('--mw-text', '#9a9a9a');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, mh);
      ctx.font = '11px ' + mono(); ctx.textBaseline = 'middle';
      const w = pw(); const h = ph();
      const yr = yRange();
      if (!yr) {
        ctx.fillStyle = txt; ctx.textAlign = 'center'; ctx.fillText(visibleTenors().length ? 'Aucune donnée dans cette zone (double-clic pour tout afficher)' : 'Sélectionne au moins une échéance', w / 2, h / 2);
        ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(w + 0.5, 0); ctx.lineTo(w + 0.5, mh); ctx.moveTo(0, h + 0.5); ctx.lineTo(W, h + 0.5); ctx.stroke();
        legendHtml(null); syncBtns(); return;
      }
      const [y0, y1] = yr;
      const Y = (v) => h - ((v - y0) / (y1 - y0)) * h;
      const yToV = (y) => y0 + ((h - y) / h) * (y1 - y0);

      // quadrillage + échelle des prix (à droite)
      const step = niceStep(y1 - y0, Math.max(3, Math.floor(h / 55)));
      const dec = step < 0.1 ? 2 : step < 1 ? 2 : 1;
      ctx.textAlign = 'left'; ctx.strokeStyle = grid; ctx.fillStyle = txt; ctx.lineWidth = 1;
      for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) {
        const y = Math.round(Y(v)) + 0.5; if (y < 8 || y > h - 8) continue;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        ctx.fillText(fmt(v, dec) + '%', w + 8, y);
      }
      // échelle du temps
      const span = st.b - st.a; ctx.textAlign = 'center';
      const ticks = [];
      if (span <= 45) { for (let d = Math.ceil(st.a / 7) * 7; d <= st.b; d += 7) { const dt = new Date(d * DAY); ticks.push([d, `${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`]); } } else {
        const m = span <= 200 ? 1 : span <= 450 ? 2 : span <= 900 ? 3 : 6;
        const s = new Date(st.a * DAY); let yy = s.getUTCFullYear(); let mm = Math.floor(s.getUTCMonth() / m) * m;
        for (let k = 0; k < 400; k++) {
          const d = Date.UTC(yy, mm, 1) / DAY;
          if (d > st.b) break;
          if (d >= st.a) ticks.push([d, mm === 0 ? String(yy) : MONTHS[mm]]);
          mm += m; if (mm >= 12) { mm -= 12; yy += 1; }
        }
      }
      ticks.forEach(([d, lab]) => {
        const x = Math.round(X(d)) + 0.5; if (x < 20 || x > w - 20) return;
        ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        ctx.fillStyle = txt; ctx.fillText(lab, x, h + AXIS_H / 2 + 1);
      });

      // courbes
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
      const vis = visibleTenors();
      vis.forEach((t) => {
        const arr = r.y[t]; ctx.strokeStyle = colorOf(t); ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.beginPath();
        let first = true;
        for (let i = 0; i < r.d.length; i++) {
          const v = arr[i]; if (v == null) continue;
          if (r.d[i] < st.a - 40 && (i + 1 < r.d.length && r.d[i + 1] < st.a - 40)) continue;
          const x = X(r.d[i]); const y = Y(v);
          if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
          if (x > w + 40) break;
        }
        ctx.stroke();
      });
      ctx.restore();

      // dernier cours de chaque courbe : pastille colorée sur l'échelle
      vis.forEach((t) => {
        const arr = r.y[t]; let i = arr.length - 1; while (i >= 0 && arr[i] == null) i--;
        if (i < 0) return;
        const y = Y(arr[i]); if (y < 0 || y > h) return;
        const col = colorOf(t);
        ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.moveTo(Math.max(0, Math.min(w, X(r.d[i]))), y); ctx.lineTo(w, y); ctx.stroke(); ctx.restore();
        ctx.fillStyle = col; ctx.fillRect(w, y - 8, AXIS_W, 16); ctx.fillStyle = '#000'; ctx.textAlign = 'left'; ctx.fillText(fmt(arr[i]) + '%', w + 8, y);
      });

      // axes
      ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(w + 0.5, 0); ctx.lineTo(w + 0.5, mh); ctx.moveTo(0, h + 0.5); ctx.lineTo(W, h + 0.5); ctx.stroke();

      // croix de visée + étiquettes
      if (st.cross && st.cross.x >= 0 && st.cross.x <= w && st.cross.y >= 0 && st.cross.y <= h) {
        const lab = cssVar('--mw-label-bg', '#2a2e39'); const labT = cssVar('--mw-label-text', '#ffffff');
        const i = nearest(dayAt(st.cross.x)); const cx = Math.round(X(r.d[i])) + 0.5; const cy = Math.round(st.cross.y) + 0.5;
        ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = cssVar('--mw-cross', '#9598a1');
        ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.stroke(); ctx.restore();
        ctx.fillStyle = lab; ctx.fillRect(w, cy - 9, AXIS_W, 18); ctx.fillStyle = labT; ctx.textAlign = 'left'; ctx.fillText(fmt(yToV(st.cross.y)) + '%', w + 8, cy);
        const tl = fmtDate(r.d[i]); const tw = ctx.measureText(tl).width + 16; const tx = Math.max(0, Math.min(w - tw / 2, cx - tw / 2));
        ctx.fillStyle = lab; ctx.fillRect(tx, h + 1, tw, AXIS_H - 2); ctx.fillStyle = labT; ctx.textAlign = 'center'; ctx.fillText(tl, tx + tw / 2, h + AXIS_H / 2 + 1);
        legendHtml(i);
      } else legendHtml(null);
      syncBtns();
    }

    function syncBtns() {
      ranges.querySelectorAll('[data-rng]').forEach((b) => b.classList.toggle('is-active', Number(b.dataset.rng) === st.range));
    }

    ranges.addEventListener('click', (ev) => { const b = ev.target.closest('[data-rng]'); if (b) setRange(Number(b.dataset.rng)); });
    const pos = (ev) => { const r = cv.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
    cv.addEventListener('pointermove', (ev) => {
      const p = pos(ev);
      if (st.drag) {
        const dd = (st.drag.x - p.x) / pw() * (st.drag.b - st.drag.a);
        const [lo, hi] = bounds(); const span = st.drag.b - st.drag.a;
        let a = st.drag.a + dd; a = Math.max(lo - span * 0.5, Math.min(hi + span * 0.5 - span, a));
        st.a = a; st.b = a + span; st.range = -1;
        st.cross = p; redraw(); return;
      }
      st.cross = p; redraw();
    });
    cv.addEventListener('pointerleave', () => { st.cross = null; redraw(); });
    cv.addEventListener('pointerdown', (ev) => { if (ev.button > 0) return; const p = pos(ev); st.drag = { x: p.x, a: st.a, b: st.b }; try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* ignoré */ } });
    const endDrag = () => { st.drag = null; };
    cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);
    cv.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const p = pos(ev); const t = dayAt(p.x); const k = ev.deltaY < 0 ? 0.8 : 1.25;
      let a = t - (t - st.a) * k; let b = t + (st.b - t) * k;
      if (b - a < 7) { const m = (a + b) / 2; a = m - 3.5; b = m + 3.5; }
      st.a = a; st.b = b; st.range = -1; st.cross = p; redraw();
    }, { passive: false });
    cv.addEventListener('dblclick', () => setRange(DEFAULT_RANGE));
    if (window.ResizeObserver) new ResizeObserver(() => { if (host.clientWidth > 0) { if (!st.fitted) fit(); else redraw(); } }).observe(host);
    return me;
  }

  /* ---------- graphique en bâtons (rendements actuels par échéance) ---------- */
  function renderBars(host, code) {
    const r = rows[code];
    if (!r || !r.d.length) { host.innerHTML = ''; return; }
    const W = Math.max(300, host.clientWidth || 800);
    // très grand écran : courbes et bâtons côte à côte, à la même hauteur (voir style.css)
    const ln = host.closest('.yl-body') && host.closest('.yl-body').querySelector('.yl-line');
    const H = window.innerWidth >= SIDE_MIN && ln && ln.clientHeight > 0 ? Math.max(260, ln.clientHeight - 46) : (W < 560 ? 280 : 320);
    const cur = {}; const prev = {}; let lastIdx = -1;
    r.tenors.forEach((t) => {
      const arr = r.y[t]; let i = arr.length - 1; while (i >= 0 && arr[i] == null) i--;
      if (i < 0) return;
      cur[t] = arr[i]; lastIdx = Math.max(lastIdx, i);
      let k = i - 1; while (k >= 0 && arr[k] == null) k--;
      if (k >= 0) prev[t] = arr[k];
    });
    const list = r.tenors.filter((t) => cur[t] != null);
    if (!list.length) { host.innerHTML = ''; return; }
    const vals = list.map((t) => cur[t]);
    const m = { l: 54, r: 10, t: 14, b: 40 };
    const mn = Math.min(...vals); const mx = Math.max(...vals);
    const step = niceStep((mx - mn) + 0.4, 6);
    const y0 = mn < 0 ? Math.floor((mn - 0.1) / step) * step : Math.floor((mn - 0.15) / step) * step;
    const y1 = Math.ceil((mx + 0.1) / step) * step;
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
    const base = Y(mn < 0 ? 0 : y0);
    const grid = cssVar('--yc-grid', '#2a2a2a'); const txt = cssVar('--yc-text', '#9a9a9a');
    const id = 'ylGrad' + code;
    let g = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${cssVar('--yc-bar-top', '#4d94ff')}"/><stop offset="100%" stop-color="${cssVar('--yc-bar-bottom', '#0a3a7a')}"/></linearGradient></defs>`;
    for (let v = y0; v <= y1 + step / 2; v += step) {
      const y = Y(v);
      g += `<line x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}" stroke="${grid}" stroke-width="1"/><text x="${m.l - 8}" y="${y + 4}" text-anchor="end" fill="${txt}" font-size="11" font-family="${mono()}">${fmt(v, step < 0.1 ? 2 : 1)}%</text>`;
    }
    const n = list.length; const slot = (W - m.l - m.r) / n; const bw = Math.min(70, slot * 0.64);
    list.forEach((t, i) => {
      const v = cur[t]; const cx = m.l + slot * (i + 0.5); const y = Y(v);
      const top = Math.min(y, base); const hgt = Math.max(1, Math.abs(base - y));
      const d = prev[t] != null ? Math.round((v - prev[t]) * 100) : null;
      const tip = `${LABEL[t]} : ${fmt(v)} %` + (d == null ? '' : ` · veille : ${d >= 0 ? '+' : '−'}${Math.abs(d)} pb`);
      g += `<g class="yc-bar"><rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${hgt}" rx="2" fill="url(#${id})"><title>${esc(tip)}</title></rect>` +
        `<text x="${cx}" y="${top - 5}" text-anchor="middle" fill="${cssVar('--text', '#e6e6e6')}" font-size="11" font-weight="700" font-family="${mono()}">${fmt(v)}</text>` +
        `<text x="${cx}" y="${H - 14}" text-anchor="middle" fill="${txt}" font-size="${slot < 44 ? 9 : 11}" font-family="${mono()}">${SHORT[t]}</text></g>`;
    });
    host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Rendements par échéance ${code}">${g}</svg>`;
  }

  /* ---------- panneaux ---------- */
  function skeleton(p, code) {
    const row = rows[code];
    if (!row) {
      let msg = 'Chargement…';
      if (failed) msg = 'Données indisponibles pour le moment.';
      else if (loaded) msg = `Pas de données de rendement pour ${code} : aucune source gratuite accessible pour cette devise (${NAMES[code]}).`;
      p.el.innerHTML = `<h3 class="cw-title">${code}</h3><p class="yl-empty">${esc(msg)}</p>`;
      p.mode = 'empty'; p.line = null; return;
    }
    p.el.innerHTML = `<h3 class="cw-title">${code}</h3>
      <div class="yl-info"></div>
      <div class="fxs-legend yl-chips"></div>
      <div class="yl-body">
        <div class="yl-line"></div>
        <div class="yl-bars"><div class="yl-bars-title">Rendements par échéance · dernier jour connu</div><div class="yl-bars-host"></div></div>
      </div>`;
    p.mode = 'full';
    p.chips = p.el.querySelector('.yl-chips');
    p.chips.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-t]'); if (!b) return;
      const t = b.dataset.t;
      if (p.hidden.has(t)) p.hidden.delete(t); else p.hidden.add(t);
      saveHidden(code, p.hidden); chips(code); if (p.line) p.line.redraw();
    });
    p.line = createLine(p.el.querySelector('.yl-line'), code);
    p.barsHost = p.el.querySelector('.yl-bars-host');
    if (window.ResizeObserver) { let t = null; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => renderBars(p.barsHost, code), 120); }).observe(p.barsHost); }
  }

  function chips(code) {
    const p = panels[code]; const r = rows[code]; if (!p || !r || !p.chips) return;
    p.chips.innerHTML = r.tenors.map((t) => {
      const arr = r.y[t]; let i = arr.length - 1; while (i >= 0 && arr[i] == null) i--;
      const off = p.hidden.has(t);
      return `<button type="button" class="fxs-chip${off ? ' is-off' : ''}" data-t="${t}" aria-pressed="${off ? 'false' : 'true'}" style="--chip:${colorOf(t)}"><span class="fxs-dot"></span><span class="fxs-cur">${LABEL[t]}</span><span class="fxs-val">${i >= 0 ? fmt(arr[i]) + '%' : ''}</span></button>`;
    }).join('');
  }

  function renderPanel(code) {
    const p = panels[code]; if (!p || p.el.hidden) return;
    const row = rows[code];
    const want = row ? 'full' : 'empty';
    if (p.mode !== want || (want === 'empty' && p.lastMsg !== `${loaded}${failed}`)) { skeleton(p, code); p.lastMsg = `${loaded}${failed}`; }
    if (want !== 'full') return;
    const info = p.el.querySelector('.yl-info');
    const last = row.d.length ? fmtDate(row.d[row.d.length - 1]) : '—';
    if (info) info.textContent = `${row.source} · dernière clôture : ${last}`;
    chips(code);
    if (p.line) p.line.fit();
    renderBars(p.barsHost, code);
  }

  function renderAll() { CODES.forEach(renderPanel); }

  function build() {
    const sec = document.getElementById(PANEL_ID); if (!sec) return;
    const host = sec.querySelector('.currency-panels'); if (!host) return;
    if (!toolbarBuilt) {
      toolbarBuilt = true;
      const bar = document.createElement('div');
      bar.className = 'calendar-toolbar';
      bar.innerHTML = '<span class="calendar-toolbar-title">Rendement</span><span class="speeches-toolbar-info">Rendements des obligations d\'État par échéance · clique sur une échéance pour l\'afficher / la masquer</span>';
      sec.insertBefore(bar, host);
    }
    const hid = loadHidden();
    host.querySelectorAll(`.currency-panel[data-win="${WIN}"]`).forEach((el) => {
      const code = el.dataset.currency;
      if (!CODES.includes(code) || panels[code]) return;
      panels[code] = { el, mode: '', hidden: new Set(Array.isArray(hid[code]) ? hid[code] : []) };
    });
  }

  function refresh() { build(); renderAll(); load(false); setTimeout(renderAll, 80); }
  window.Yields = { refresh, reload: () => load(true) };

  document.addEventListener('fx-currency-select', (e) => { if (e.detail && e.detail.win === WIN) { build(); setTimeout(renderAll, 0); } });
  window.addEventListener('fx-theme-changed', () => renderAll());
  document.addEventListener('DOMContentLoaded', () => {
    build();
    if (window.Auth && window.Auth.onAuthStateChange) window.Auth.onAuthStateChange((s) => { if (s) load(true); });
    setInterval(() => { const s = document.getElementById(PANEL_ID); if (s && !s.hidden && !document.hidden) load(true); }, POLL_MS);
  });
})();
