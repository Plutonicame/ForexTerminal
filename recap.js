'use strict';

/**
 * recap.js
 * Fenêtre « Session Recap » : brief du matin en français sur tout ce qui s'est passé dans FXT depuis 21 h (Paris) la veille
 * (ou depuis 21 h aujourd'hui si on est passé 21 h) : sentiment du risque, force des devises, écarts avec tes biais de
 * Note fondamentale, news, données éco, discours, banques centrales, taux. Analyse faite par l'edge function fx-insight (mode recap).
 * Bouton calendrier du bandeau : Session (par défaut), Semaine (7 jours) ou Mois (30 jours). Semaine / Mois : une liste d'éléments
 * importants avec analyse pour chaque devise (8 onglets), faite par l'edge function fx-period.
 * Exclus : calculateur de risque, paramètres, notes.
 * Couleurs : style.css (variables --rcp-*) ou Paramètres > Thème > Session Recap.
 */
(function () {
  const PANEL_ID = 'tab-recap';
  const LS_LAST = 'fxt-recap-last';
  const LS_MODE = 'fxt-recap-mode';
  const LS_CCY = 'fxt-recap-ccy';
  const CCYS = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'];
  const MODES = { session: { label: 'Session', sub: 'Depuis 21 h (Paris)' }, week: { label: 'Semaine', sub: '7 derniers jours', days: 7 }, month: { label: 'Mois', sub: '30 derniers jours', days: 30 } };
  const KIND_LABEL = { mouvement: 'Mouvement', donnee: 'Donnée', discours: 'Discours', taux: 'Taux', news: 'News', changement: 'Nouveau' };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
  let mode = MODES[lsGet(LS_MODE)] ? lsGet(LS_MODE) : 'session';
  let ccy = CCYS.includes(lsGet(LS_CCY)) ? lsGet(LS_CCY) : 'USD';
  const periods = {}; // jours -> { results: {devise: analyse}, errors, until, error, loading }
  let sectionEl = null;
  let built = false;
  let busy = false;
  let body = null;
  let meta = null;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function parisHour(d) {
    return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric', hourCycle: 'h23' }).format(d));
  }
  function parisOffsetMs(d) {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
      .formatToParts(d).forEach((x) => { if (x.type !== 'literal') p[x.type] = Number(x.value); });
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(d.getTime() / 1000) * 1000;
  }
  // Dernier 21:00 heure de Paris déjà passé
  function sinceMs() {
    const now = new Date();
    const off = parisOffsetMs(now);
    const local = new Date(now.getTime() + off); // « heure murale » Paris exprimée en UTC
    let day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 21, 0, 0);
    if (local.getTime() < day) day -= 86400000;
    return day - off;
  }
  const fmt = (ms) => new Date(ms).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

  function render(r, since, at) {
    const secs = (r.sections || []).map((s) => `<section class="rcp-sec"><h3 class="rcp-h">${esc(s.title)}</h3><ul class="rcp-ul">${(s.points || []).map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>`).join('');
    const gaps = (r.bias_gaps || []).length
      ? `<section class="rcp-sec rcp-gaps"><h3 class="rcp-h">Écarts avec tes biais</h3>${r.bias_gaps.map((g) => `<div class="rcp-gap"><span class="rcp-chip">${esc(g.ccy)}</span>${esc(g.note)}</div>`).join('')}</section>`
      : '';
    body.innerHTML = `<p class="rcp-headline">${esc(r.headline)}</p>${secs}${gaps}`;
    meta.textContent = 'Du ' + fmt(since) + ' à ' + new Date(at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  }

  async function generate(force) {
    if (busy) return;
    const c = window.Auth && window.Auth.getClient && window.Auth.getClient();
    if (!c) return;
    busy = true;
    const since = sinceMs();
    if (mode !== 'session') { busy = false; return; }
    meta.textContent = 'Du ' + fmt(since) + ' · analyse en cours…';
    if (!body.querySelector('.rcp-headline')) body.innerHTML = '<p class="rcp-dim">Analyse de tout FXT en cours (risque, devises, news, éco, discours, taux)…</p>';
    try {
      const biases = window.Understand && window.Understand.getBiases ? await window.Understand.getBiases() : {};
      const { data, error } = await c.functions.invoke('fx-insight', { body: { mode: 'recap', since, biases, force: !!force } });
      if (error || !data || !data.ok) throw new Error((data && data.error) || (error && error.message) || 'analyse indisponible');
      render(data.result, since, Date.now());
      try { localStorage.setItem(LS_LAST, JSON.stringify({ since, at: Date.now(), result: data.result })); } catch (e) { /* ignore */ }
    } catch (e) {
      if (!body.querySelector('.rcp-headline')) body.innerHTML = '';
      body.insertAdjacentHTML('afterbegin', `<p class="rcp-err">${esc(e.message || e)}</p>`);
      meta.textContent = 'Du ' + fmt(since);
    } finally { busy = false; }
  }

  /* ---------------- Semaine / Mois : une devise à la fois ---------------- */
  const dShort = (ms) => new Date(ms).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit' });
  function periodMeta(st, days) {
    const until = (st && st.until) || Date.now();
    return 'Du ' + dShort(until - days * 86400000) + ' au ' + dShort(until);
  }
  // periods[jours] = { loading, results: {USD: {...}}, errors: {GBP: '...'}, until, error }  (les 8 devises sont demandées d'un coup)
  function renderPeriod() {
    if (mode === 'session') return;
    const days = MODES[mode].days;
    const st = periods[days];
    meta.textContent = periodMeta(st, days) + ' · ' + ccy;
    if (!st || st.loading) { body.innerHTML = `<p class="rcp-dim">Analyse des 8 devises sur ${days === 7 ? 'la semaine' : 'le mois'} en cours (chiffres, discours, news, taux)… quelques dizaines de secondes.</p>`; return; }
    const res = st.results && st.results[ccy];
    if (!res) {
      const msg = st.error || (st.errors && st.errors[ccy]) || 'analyse indisponible';
      body.innerHTML = `<p class="rcp-err">${esc(msg)}</p><button type="button" class="rcp-btn rcp-retry">Réessayer</button>`;
      return;
    }
    const items = (res.items || []).map((it) => `<div class="un-item un-item--for"><button type="button" class="un-item-head" aria-expanded="false"><span class="un-chev">▸</span><span class="rcp-chip rcp-chip--${esc(it.kind)}">${esc(KIND_LABEL[it.kind] || it.kind)}</span><span>${esc(it.title)}</span></button><div class="un-item-body" hidden>${esc(it.analysis)}</div></div>`).join('');
    body.innerHTML = `<p class="rcp-headline">${esc(res.headline)}</p>${items || '<p class="rcp-dim">Rien de marquant sur la période.</p>'}`;
  }
  async function loadPeriod(force) {
    if (mode === 'session') return;
    const c = window.Auth && window.Auth.getClient && window.Auth.getClient();
    if (!c) return;
    const days = MODES[mode].days;
    const st = periods[days];
    if (st && st.loading) { renderPeriod(); return; }
    // déjà chargé : on ne redemande que si Actualiser, ou si la devise affichée a échoué
    if (st && st.results && !force && st.results[ccy]) { renderPeriod(); return; }
    const only = st && st.results && Object.keys(st.results).length && !force ? ccy : 'ALL'; // « Réessayer » sur une devise en échec : seulement celle-là
    const prev = st && st.results && Object.keys(st.results).length ? st : null;
    periods[days] = { loading: true, results: prev ? prev.results : {}, errors: {}, until: prev ? prev.until : null };
    renderPeriod();
    let next;
    try {
      const { data, error } = await c.functions.invoke('fx-period', { body: { ccy: only, days, force: !!force } });
      if (error || !data || !data.ok) throw new Error((data && data.error) || (error && error.message) || 'analyse indisponible');
      next = { results: { ...((prev && only !== 'ALL') ? prev.results : {}), ...data.results }, errors: data.errors || {}, until: data.until || Date.now() };
    } catch (e) {
      next = { results: prev && only !== 'ALL' ? prev.results : {}, errors: {}, error: (e && e.message) || String(e), until: prev ? prev.until : null };
    }
    periods[days] = next;
    if (mode !== 'session' && MODES[mode].days === days) renderPeriod();
  }

  /* ---------------- bandeau : bouton calendrier + onglets de devises ---------------- */
  function syncChrome() {
    if (!sectionEl) return;
    sectionEl.querySelector('.rcp-period-label').textContent = MODES[mode].label;
    sectionEl.querySelectorAll('.rcp-opt').forEach((o) => o.setAttribute('aria-checked', String(o.dataset.mode === mode)));
    const bar = sectionEl.querySelector('.rcp-ccybar');
    bar.hidden = mode === 'session';
    bar.querySelectorAll('.currency-card').forEach((b) => {
      const on = b.dataset.rcpCcy === ccy;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  function setMode(m) {
    if (!MODES[m]) return;
    mode = m; lsSet(LS_MODE, m);
    syncChrome();
    if (m === 'session') {
      body.innerHTML = '';
      try {
        const last = JSON.parse(lsGet(LS_LAST) || 'null');
        if (last && last.result && last.since === sinceMs()) render(last.result, last.since, last.at);
      } catch (e) { /* ignore */ }
      generate(false);
    } else loadPeriod(false);
  }
  function toggleMenu(open) {
    const menu = sectionEl.querySelector('.rcp-menu');
    const btn = sectionEl.querySelector('.rcp-period');
    const show = open == null ? menu.hidden : open;
    menu.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
  }

  const CAL_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>';
  function build() {
    if (built) return;
    const sec = document.getElementById(PANEL_ID);
    if (!sec) return;
    built = true; sectionEl = sec;
    sec.innerHTML = `<div class="currency-bar rcp-ccybar" role="tablist" aria-label="Devises" hidden>${CCYS.map((c) => `<button type="button" class="currency-card" role="tab" data-rcp-ccy="${c}" aria-selected="false">${c}</button>`).join('')}</div>
      <div class="calendar-toolbar"><span class="calendar-toolbar-title">Session Recap</span>
        <div class="calendar-toolbar-tools rcp-tools">
          <button type="button" class="rcp-period" aria-haspopup="true" aria-expanded="false" title="Choisir la période analysée">${CAL_ICON}<span class="rcp-period-label"></span></button>
          <div class="rcp-menu" role="menu" hidden>${Object.keys(MODES).map((k) => `<button type="button" class="rcp-opt" role="menuitemradio" data-mode="${k}" aria-checked="false"><span class="rcp-opt-t">${MODES[k].label}</span><span class="rcp-opt-s">${MODES[k].sub}</span></button>`).join('')}</div>
        </div>
      </div>
      <div class="rcp-wrap"><div class="rcp-top"><span class="rcp-meta"></span><button type="button" class="rcp-btn">Actualiser</button></div><div class="rcp-body"></div></div>`;
    body = sec.querySelector('.rcp-body');
    meta = sec.querySelector('.rcp-meta');
    sec.querySelector('.rcp-btn').addEventListener('click', () => { if (mode === 'session') generate(true); else loadPeriod(true); });
    sec.addEventListener('click', (ev) => {
      const t = ev.target;
      if (t.closest('.rcp-period')) { toggleMenu(); return; }
      const opt = t.closest('.rcp-opt');
      if (opt) { toggleMenu(false); setMode(opt.dataset.mode); return; }
      const tab = t.closest('[data-rcp-ccy]');
      if (tab) {
        if (tab.dataset.rcpCcy !== ccy) { ccy = tab.dataset.rcpCcy; lsSet(LS_CCY, ccy); syncChrome(); if (mode !== 'session') renderPeriod(); }
        return;
      }
      const h = t.closest('.un-item-head');
      if (h) {
        const open = h.getAttribute('aria-expanded') !== 'true';
        h.setAttribute('aria-expanded', String(open));
        h.querySelector('.un-chev').textContent = open ? '▾' : '▸';
        h.nextElementSibling.hidden = !open;
        return;
      }
      if (t.closest('.rcp-retry')) { loadPeriod(false); return; }
      toggleMenu(false);
    });
    document.addEventListener('click', (ev) => { if (built && !ev.target.closest('.rcp-tools')) toggleMenu(false); });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && built) toggleMenu(false); });
    syncChrome();
    if (mode === 'session') {
      try {
        const last = JSON.parse(lsGet(LS_LAST) || 'null');
        if (last && last.result && last.since === sinceMs()) render(last.result, last.since, last.at);
      } catch (e) { /* ignore */ }
    }
  }

  window.Recap = { refresh() { build(); if (mode === 'session') generate(false); else loadPeriod(false); } };
})();
