'use strict';

/**
 * understand.js
 * Fenêtre « Compréhension fondamentale » : compare, pour chaque devise, le biais noté dans
 * Note fondamentale (Analyse fondamentale > année > mois > semaine en cours > onglet devise, compteur 0-100)
 * avec la force réelle de la devise (indicateur de force des devises, fx_strength).
 *  - biais respecté : on montre seulement le compteur et la courbe de force de la devise ;
 *  - biais non respecté : l'edge function fx-insight (mode bias) passe en revue news, données éco, discours,
 *    Trump, banques, taux, macro et sentiment du risque, et liste les raisons probables de l'écart
 *    + celles qui pourraient quand même aller dans le sens du biais. Un clic sur une raison ouvre son analyse.
 * L'analyse relit aussi la note de la semaine (onglet de la devise : récap + scénarios + biais) et vérifie, point par point,
 * si ce qui était prévu se confirme, se contredit ou n'est pas encore arrivé (même quand le biais est respecté).
 * Exclus de l'analyse : calculateur de risque, paramètres, notes.
 * Expose aussi Understand.getBiases() (utilisé par Session Recap).
 * Couleurs : style.css (variables --un-*) ou Paramètres > Thème > Compréhension fondamentale.
 */
(function () {
  const PANEL_ID = 'tab-understand';
  const CCYS = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'];
  const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  const LS_SEL = 'fxt-understand-sel';
  const DEAD = 0.05;   // % : en dessous, la devise est considérée « à plat »
  const STRONG = 0.2;  // % : mouvement jugé fort face à un biais neutre

  let built = false;
  let loading = false;
  let sel = 'USD';
  let state = null; // { path, nodes: {ccy: id}, bias: {ccy: v|null}, series, weekName }
  let tabsEl = null;
  let bodyEl = null;
  const insights = {}; // ccy -> { key, result, loading, error }

  try { const s = localStorage.getItem(LS_SEL); if (CCYS.includes(s)) sel = s; } catch (e) { /* stockage indisponible */ }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const client = () => window.Auth && window.Auth.getClient && window.Auth.getClient();

  function parisParts(d) {
    const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
    const o = {};
    f.formatToParts(d).forEach((p) => { if (p.type !== 'literal') o[p.type] = Number(p.value); });
    return o;
  }

  // Arbre : Analyse fondamentale > année > mois > semaine (la plus récente dont le 1er jour est passé) > devises
  async function loadTree() {
    const c = client();
    if (!c) throw new Error('non connecté');
    const { data, error } = await c.from('fundamental_nodes').select('id,parent_id,name,content');
    if (error) throw error;
    const kids = (pid) => (data || []).filter((n) => n.parent_id === pid);
    const norm = (s) => String(s || '').trim().toLowerCase();
    const now = parisParts(new Date());
    const group = kids(null).find((n) => norm(n.name) === 'analyse fondamentale');
    if (!group) throw new Error('groupe « Analyse fondamentale » introuvable');
    // Une semaine « 30-6 » rangée sous Décembre commence en fait le 30 novembre :
    // on parcourt tous les mois (année courante + suivante + précédente) et on
    // retient la semaine dont le 1er jour réel est le plus récent sans dépasser aujourd'hui.
    const todayN = now.year * 10000 + now.month * 100 + now.day;
    let best = null; let bestMonth = null; let bestYear = null;
    [now.year - 1, now.year, now.year + 1].forEach((y) => {
      const yn = kids(group.id).find((n) => norm(n.name) === String(y));
      if (!yn) return;
      kids(yn.id).forEach((mn) => {
        const mi = MONTHS.findIndex((x) => norm(x) === norm(mn.name));
        if (mi < 0) return;
        kids(mn.id).forEach((w) => {
          const m = /^\s*(\d{1,2})\s*[-–—]\s*(\d{1,2})\s*$/.exec(w.name || '');
          if (!m) return;
          const sd = Number(m[1]); const ed = Number(m[2]);
          let sy = y; let sm = mi + 1;
          if (ed < sd) { sm -= 1; if (sm < 1) { sm = 12; sy -= 1; } } // semaine à cheval sur le mois précédent
          const startN = sy * 10000 + sm * 100 + sd;
          if (startN <= todayN && (!best || startN > best.startN)) { best = { node: w, startN }; bestMonth = MONTHS[mi]; bestYear = y; }
        });
      });
    });
    if (!best) throw new Error('semaine en cours introuvable dans « Analyse fondamentale »');
    const nodes = {}; const notes = {};
    kids(best.node.id).forEach((n) => { const code = String(n.name || '').trim().toUpperCase(); if (CCYS.includes(code)) { nodes[code] = n.id; notes[code] = String(n.content || '').trim(); } });
    return { weekName: best.node.name, month: bestMonth, year: bestYear, nodes, notes, weekNote: String(best.node.content || '').trim() };
  }

  async function loadStrength() {
    const c = client();
    const { data, error } = await c.from('fx_strength').select('week_start,series').eq('id', 'current').limit(1);
    if (error) throw error;
    return data && data[0] ? data[0].series : null;
  }

  function currentBiases(nodes) {
    const F = window.Fundamental;
    const out = {};
    CCYS.forEach((c) => { out[c] = nodes[c] && F && F.getMeter ? F.getMeter(nodes[c]) : null; });
    return out;
  }

  async function getBiases() {
    try {
      const t = await loadTree();
      return currentBiases(t.nodes);
    } catch (e) { return {}; }
  }

  function strengthOf(series, ccy) {
    const a = series && series[ccy];
    return Array.isArray(a) && a.length ? Number(a[a.length - 1]) : null;
  }

  // 'ok' | 'bad' | 'none'
  // Comparaison au NUMÉRO du compteur (0 = très haussier, 50 = neutre, 100 = très baissier),
  // pas à la couleur : 40 = biais haussier léger, 20 = haussier franc, etc.
  // e ∈ [-1 ; 1] (positif = haussier). Le mouvement toléré se resserre quand la conviction monte :
  //  - biais haussier (e > 0) : la devise ne doit pas reculer plus que  L = e·HALF − STRONG·(1−e)
  //  - biais baissier (e < 0) : symétrique (elle ne doit pas monter plus que −L)
  //  - 50 pile : neutre, la devise ne doit pas bouger plus que ± STRONG
  // Aller plus loin que prévu dans le sens du biais n'est jamais une violation.
  const HALF = 0.1;
  function verdictOf(bias, s) {
    if (bias == null || s == null) return 'none';
    const e = Math.max(-1, Math.min(1, (50 - bias) / 50));
    if (e === 0) return Math.abs(s) >= STRONG ? 'bad' : 'ok';
    const a = Math.abs(e);
    const floor = a * HALF - STRONG * (1 - a); // mouvement minimal admis dans le sens du biais
    return s * Math.sign(e) >= floor ? 'ok' : 'bad';
  }
  const biasWord = (b) => (b < 50 ? 'haussier' : b > 50 ? 'baissier' : 'neutre');
  const pct = (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' %';

  function curveSvg(series, ccy) {
    const t = series && series.t; const a = series && series[ccy];
    if (!Array.isArray(t) || !Array.isArray(a) || a.length < 2) return '<p class="un-dim">Courbe indisponible.</p>';
    const W = 640; const H = 200; const pl = 44; const pr = 10; const pt = 12; const pb = 22;
    const lo = Math.min(0, ...a); const hi = Math.max(0, ...a);
    const span = (hi - lo) || 1;
    const x = (i) => pl + (i / (a.length - 1)) * (W - pl - pr);
    const y = (v) => pt + (1 - (v - lo) / span) * (H - pt - pb);
    const pts = a.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
    const days = [];
    let lastDay = null;
    t.forEach((ts, i) => {
      const d = new Date(ts * 1000);
      const key = d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'short' });
      if (key !== lastDay) { days.push([i, key]); lastDay = key; }
    });
    const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<text class="un-axis" x="${pl - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end">${v.toFixed(2)}</text><line class="un-grid" x1="${pl}" x2="${W - pr}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`).join('');
    const dl = days.map(([i, k]) => `<text class="un-axis" x="${x(i).toFixed(1)}" y="${H - 6}">${esc(k)}</text>`).join('');
    return `<svg class="un-curve" viewBox="0 0 ${W} ${H}" role="img" aria-label="Force de ${ccy}">${ticks}<line class="un-zero" x1="${pl}" x2="${W - pr}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/><polyline class="un-line" points="${pts}" fill="none"/>${dl}</svg>`;
  }

  function renderTabs() {
    tabsEl.innerHTML = CCYS.map((c) => {
      const v = state ? verdictOf(state.bias[c], strengthOf(state.series, c)) : 'none';
      return `<button type="button" class="un-tab${c === sel ? ' is-active' : ''}" data-ccy="${c}" role="tab" aria-selected="${c === sel}"><span class="un-dot un-dot--${v}"></span>${c}</button>`;
    }).join('');
  }

  function itemsHtml(list, kind) {
    if (!list || !list.length) return '<p class="un-dim">Rien de notable dans les données.</p>';
    return list.map((it, i) => `<div class="un-item un-item--${kind}"><button type="button" class="un-item-head" aria-expanded="false" data-i="${kind}-${i}"><span class="un-chev">▸</span>${esc(it.title)}</button><div class="un-item-body" hidden>${esc(it.analysis)}</div></div>`).join('');
  }

  // el/ccy : par défaut la fenêtre ; embedded = vue d'une page devise (sans la courbe, affichée à part)
  function renderBody(el = bodyEl, ccy = sel, embedded = false) {
    if (!state || !el) return;
    const b = state.bias[ccy];
    const s = strengthOf(state.series, ccy);
    const v = verdictOf(b, s);
    const F = window.Fundamental;
    let html = `<div class="un-head"><div class="un-gauge" data-un-gauge></div><div class="un-facts">
      <div class="un-ccy">${ccy}</div>
      <div class="un-line-fact"><span class="un-dim">Biais</span> <b>${b == null ? 'non défini' : biasWord(b) + ' (' + Math.round(b) + ')'}</b></div>
      <div class="un-line-fact"><span class="un-dim">Force depuis lundi</span> <b class="${s == null ? '' : s >= 0 ? 'un-up' : 'un-down'}">${s == null ? '–' : pct(s)}</b></div>
      <div class="un-ctx un-dim">Semaine ${esc(state.weekName)} · ${esc(state.month)} ${state.year}</div></div></div>`;
    if (v === 'none') {
      html += b == null
        ? `<p class="un-note">Aucun compteur sur l'onglet ${ccy} de la semaine ${esc(state.weekName)}. Dans Note fondamentale : clic droit sur l'onglet > Compteur.</p>`
        : '<p class="un-note">Force des devises indisponible.</p>';
    } else if (v === 'ok') {
      html += '<div class="un-banner un-banner--ok">Biais respecté : le marché va dans ton sens.</div><div class="un-ai" data-un-ai></div>';
    } else {
      const why = b < 50 ? `ton biais est haussier (${Math.round(b)}) mais la devise recule trop` : b > 50 ? `ton biais est baissier (${Math.round(b)}) mais la devise monte trop` : 'ton biais est neutre (50) mais la devise bouge fortement';
      html += `<div class="un-banner un-banner--bad">Biais non respecté : ${why}.</div><div class="un-ai" data-un-ai></div>`;
    }
    if (!embedded) html += `<div class="un-card">${curveSvg(state.series, ccy)}</div>`;
    el.innerHTML = html;
    const gh = el.querySelector('[data-un-gauge]');
    if (gh && F && F.gauge && b != null) gh.appendChild(F.gauge(b));
    else if (gh) gh.remove();
    if (v === 'bad' || (v === 'ok' && state.notes[ccy])) renderAi(false, el, ccy);
    else if (v === 'ok') { const h = el.querySelector('[data-un-ai]'); if (h) h.remove(); }
  }

  function renderAi(force, el = bodyEl, ccy = sel) {
    const host = el && el.querySelector('[data-un-ai]');
    if (!host) return;
    const b = state.bias[ccy];
    const note = state.notes[ccy] || '';
    const violated = verdictOf(b, strengthOf(state.series, ccy)) === 'bad';
    const key = ccy + '|' + b + '|' + violated + '|' + note.length + '|' + (strengthOf(state.series, ccy) || 0).toFixed(1);
    let st = insights[ccy];
    if (!st || st.key !== key || force) {
      st = insights[ccy] = { key, result: null, loading: true, error: null };
      const c = client();
      c.functions.invoke('fx-insight', { body: { mode: 'bias', ccy, bias: b, violated, note, weekNote: state.weekNote || '', force: !!force } }).then(({ data, error }) => {
        if (error || !data || !data.ok) throw new Error((data && data.error) || (error && error.message) || 'analyse indisponible');
        st.result = data.result;
      }).catch((e) => { st.error = e.message || String(e); }).finally(() => {
        st.loading = false;
        if (bodyEl && sel === ccy && bodyEl.querySelector('[data-un-ai]')) renderAi(false, bodyEl, ccy);
        embeds.forEach((e) => { if (e.kind === 'view' && e.ccy === ccy && e.el.isConnected && e.el.querySelector('[data-un-ai]')) renderAi(false, e.el, ccy); });
      });
    }
    if (st.loading) { host.innerHTML = '<p class="un-dim">Analyse en cours (news, données éco, discours, risque…)</p>'; return; }
    if (st.error) { host.innerHTML = `<p class="un-note">${esc(st.error)}</p><button type="button" class="un-btn" data-un-redo>Réessayer</button>`; return; }
    const r = st.result || {};
    const lines = (r.note_check || []).map((it, i) => {
      const st = it.status === 'confirmed' ? 'ok' : it.status === 'contradicted' ? 'ko' : 'wait';
      const ic = st === 'ok' ? '✓' : st === 'ko' ? '✗' : '…';
      return `<div class="un-item un-item--note-${st}"><button type="button" class="un-item-head" aria-expanded="false"><span class="un-chev">▸</span><span class="un-st un-st--${st}">${ic}</span>${esc(it.expectation)}</button><div class="un-item-body" hidden>${esc(it.analysis)}</div></div>`;
    }).join('');
    const noteHtml = !state.notes[ccy]
      ? `<p class="un-dim">Pas de note pour ${ccy} cette semaine : rien à vérifier.</p>`
      : lines ? `<h3 class="un-h">Tes notes de la semaine : ce qui était prévu</h3>${lines}` : '';
    const split = violated
      ? `<h3 class="un-h">Pourquoi le biais n'est probablement pas respecté</h3>${itemsHtml(r.against, 'against')}
      <h3 class="un-h">Pourquoi ça pourrait quand même aller dans ton sens</h3>${itemsHtml(r.for_you, 'for')}`
      : '';
    host.innerHTML = `<p class="un-verdict">${esc(r.verdict || '')}</p>${noteHtml}${split}<button type="button" class="un-btn" data-un-redo>Réanalyser</button>`;
  }

  // ---------- vues d'une seule devise (page Devise) ----------
  const embeds = [];
  function paintEmbeds() {
    for (let i = embeds.length - 1; i >= 0; i--) if (!embeds[i].el.isConnected) embeds.splice(i, 1);
    embeds.forEach((e) => {
      if (e.kind === 'strength') e.el.innerHTML = `<div class="un-card">${curveSvg(state.series, e.ccy)}</div>`;
      else renderBody(e.el, e.ccy, true);
    });
  }
  // kind : 'view' (jauge + verdict + analyse IA) ou 'strength' (courbe de force seule)
  function mount(host, ccy, kind) {
    if (!host || !CCYS.includes(ccy)) return null;
    const e = { el: host, ccy, kind: kind === 'strength' ? 'strength' : 'view' };
    host.classList.add('un-wrap', 'un-embed');
    host.innerHTML = '<p class="un-dim">Chargement…</p>';
    if (e.kind === 'view') {
      host.addEventListener('click', (ev) => {
        const h = ev.target.closest('.un-item-head');
        if (h) {
          const open = h.getAttribute('aria-expanded') !== 'true';
          h.setAttribute('aria-expanded', String(open));
          h.querySelector('.un-chev').textContent = open ? '▾' : '▸';
          h.nextElementSibling.hidden = !open;
          return;
        }
        if (ev.target.closest('[data-un-redo]')) renderAi(true, host, ccy);
      });
    }
    embeds.push(e);
    if (state) paintEmbeds(); else load();
    return { reload: load, destroy() { const k = embeds.indexOf(e); if (k >= 0) embeds.splice(k, 1); host.innerHTML = ''; } };
  }

  async function load() {
    if (loading) return;
    loading = true;
    try {
      const [t, series] = await Promise.all([loadTree(), loadStrength()]);
      state = { weekName: t.weekName, month: t.month, year: t.year, nodes: t.nodes, notes: t.notes, weekNote: t.weekNote, bias: currentBiases(t.nodes), series };
      if (tabsEl) { renderTabs(); renderBody(); }
      paintEmbeds();
      document.dispatchEvent(new Event('fx-understand-loaded'));
    } catch (e) {
      state = null;
      const msg = `<p class="un-note">Impossible de lire l'analyse fondamentale : ${esc(e && e.message || e)}.</p>`;
      if (tabsEl) tabsEl.innerHTML = '';
      if (bodyEl) bodyEl.innerHTML = msg;
      embeds.forEach((x) => { if (x.el.isConnected) x.el.innerHTML = msg; });
    } finally { loading = false; }
  }

  function build() {
    if (built) return;
    const sec = document.getElementById(PANEL_ID);
    if (!sec) return;
    built = true;
    sec.innerHTML = `<div class="calendar-toolbar"><span class="calendar-toolbar-title">Compréhension fondamentale</span></div><div class="un-wrap"><div class="un-tabs" role="tablist" aria-label="Devises"></div><div class="un-body"></div></div>`;
    tabsEl = sec.querySelector('.un-tabs');
    bodyEl = sec.querySelector('.un-body');
    tabsEl.addEventListener('click', (ev) => {
      const b = ev.target.closest('.un-tab');
      if (!b) return;
      sel = b.dataset.ccy;
      try { localStorage.setItem(LS_SEL, sel); } catch (e) { /* ignore */ }
      renderTabs(); renderBody();
    });
    bodyEl.addEventListener('click', (ev) => {
      const h = ev.target.closest('.un-item-head');
      if (h) {
        const open = h.getAttribute('aria-expanded') !== 'true';
        h.setAttribute('aria-expanded', String(open));
        h.querySelector('.un-chev').textContent = open ? '▾' : '▸';
        h.nextElementSibling.hidden = !open;
        return;
      }
      if (ev.target.closest('[data-un-redo]')) renderAi(true);
    });
    bodyEl.innerHTML = '<p class="un-dim">Chargement…</p>';
  }

  window.Understand = { refresh() { build(); load(); }, getBiases, mount, reload: load, weekNote() { return state ? { name: state.weekName, notes: state.notes } : null; } };
})();
