'use strict';

/**
 * devise.js
 * Fenêtre « Devise » (menu Macroéconomique) : 8 cases (2 lignes de 4), une par économie.
 * Chaque case affiche le nom de la devise et son code, le pays, et en fond une illustration qui évoque le pays.
 *
 *  - Les illustrations (img/devise/CODE.svg) sont des scènes dessinées en SVG avec les monuments emblématiques
 *    du pays, rendu réaliste (lumière de crépuscule, reflets). Si une image ne se charge pas, la case garde son dégradé.
 *  - Un clic sur une case envoie l'événement « fx-devise-open » (detail.code = 'USD'...) :
 *    c'est là que se branchera la page de données de l'économie.
 * Couleurs : style.css (variables --dv-*) ou Paramètres > Thème > Devise.
 */
(function () {
  const PANEL_ID = 'tab-devise';
  const art = (code) => './img/devise/' + code + '.svg';

  // code, devise, pays, cadrage de l'image, dégradé de secours
  const DEVISES = [
    { code: 'USD', name: 'Dollar américain', country: 'États-Unis', pos: '50% 30%', a: '#0a3161', b: '#b31942' },
    { code: 'EUR', name: 'Euro', country: 'Zone euro', pos: '50% 35%', a: '#003399', b: '#ffcc00' },
    { code: 'JPY', name: 'Yen', country: 'Japon', pos: '50% 40%', a: '#bc002d', b: '#f2f2f2' },
    { code: 'GBP', name: 'Livre sterling', country: 'Royaume-Uni', pos: '50% 25%', a: '#012169', b: '#c8102e' },
    { code: 'CHF', name: 'Franc suisse', country: 'Suisse', pos: '50% 50%', a: '#d52b1e', b: '#7a1710' },
    { code: 'CAD', name: 'Dollar canadien', country: 'Canada', pos: '50% 55%', a: '#d80621', b: '#6e0310' },
    { code: 'AUD', name: 'Dollar australien', country: 'Australie', pos: '50% 55%', a: '#00008b', b: '#e4002b' },
    { code: 'NZD', name: 'Dollar néo-zélandais', country: 'Nouvelle-Zélande', pos: '50% 45%', a: '#00247d', b: '#cc142b' },
  ];

  let built = false;

  function tile(d) {
    return `<button type="button" class="dv-tile" data-currency="${d.code}" aria-label="${d.name} (${d.code}) — ${d.country}" style="--dv-a:${d.a};--dv-b:${d.b}">
      <img class="dv-img" src="${art(d.code)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="object-position:${d.pos}">
      <span class="dv-shade"></span>
      <span class="dv-text">
        <span class="dv-line"><b class="dv-name">${d.name}</b><span class="dv-code">${d.code}</span></span>
        <span class="dv-country">${d.country}</span>
      </span>
    </button>`;
  }

  /* ------------------------------------------------------------------------------------------
   * Page d'une devise : rassemble, pour une seule devise, ce qui existe déjà dans les autres fenêtres.
   *   - Les panneaux de devise des fenêtres Taux, COT (+ retail), Saisonnalité et Discours sont DÉPLACÉS ici
   *     (un marqueur garde leur place) puis remis en place quand on quitte la page : une seule source de vérité.
   *   - Données macro, Compréhension fondamentale, Force des devises et Market Watch sont montés en version « une devise ».
   * ------------------------------------------------------------------------------------------ */
  const REFRESH_MS = 60 * 1000;
  const MOVED = [['rates', 'Taux d\'intérêt (Polymarket)'], ['cot', 'COT · Positionnement'], ['seasonality', 'Saisonnalité'], ['speeches', 'Discours']];
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let sec = null; let page = null; let grid = null;
  let cur = null;      // devise dont la page est ouverte (ou à rouvrir au retour sur la fenêtre)
  let engaged = false; // vrai tant que les panneaux sont sur la page
  let parts = [];      // objets à nettoyer : { destroy() }
  let moved = [];      // { panel, mark, wasHidden }
  let timer = null;
  let from = null;     // fenêtre d'où l'on vient (ex. 'tab-globe') : la flèche de retour y ramène
  let backBtn = null;

  function head(d) {
    return `<div class="dv-page-head" style="--dv-a:${d.a};--dv-b:${d.b}">
      <img class="dv-page-img" src="${art(d.code)}" alt="" decoding="async" referrerpolicy="no-referrer">
      <span class="dv-page-shade"></span>
      <button type="button" class="dv-back" data-dv-back aria-label="Retour aux devises">← Devises</button>
      <span class="dv-page-title"><b class="dv-name">${d.name}</b><span class="dv-code">${d.code}</span><span class="dv-country">${d.country}</span></span>
    </div>`;
  }

  function card(cls, title, inner) {
    const key = cls.split(' ')[0].replace('dv-c-', '');
    return `<section class="dv-card ${cls}"><h3 class="dv-card-title">${esc(title)}</h3><div class="dv-card-body" data-slot="${key}">${inner || ''}</div></section>`;
  }

  function noteHtml(code) {
    const w = window.Understand && window.Understand.weekNote ? window.Understand.weekNote() : null;
    if (!w) return '<p class="dv-dim">Chargement de la note…</p>';
    const t = w.notes && w.notes[code];
    return `<p class="dv-dim dv-note-week">Semaine ${esc(w.name)}</p>` + (t ? `<div class="dv-note-text">${esc(t)}</div>` : `<p class="dv-dim">Aucune note écrite pour ${code} cette semaine.</p>`);
  }

  function takePanel(win, code, slot) {
    const p = document.querySelector(`.currency-panel[data-win="${win}"][data-currency="${code}"]`);
    if (!p || !slot) { slot && (slot.innerHTML = '<p class="dv-dim">Indisponible.</p>'); return; }
    const mark = document.createComment('dv-' + win);
    p.parentNode.insertBefore(mark, p);
    moved.push({ panel: p, mark, wasHidden: p.hidden });
    p.hidden = false;
    slot.appendChild(p);
  }

  function engage(code) {
    const d = DEVISES.find((x) => x.code === code);
    if (!d || !sec) return;
    release();
    cur = code; engaged = true;
    grid.hidden = true;
    page.hidden = false;
    page.innerHTML = head(d) + `<div class="dv-body">
      <div class="dv-macro dv-full" data-slot="macro"></div>
      ${card('dv-c-rates', 'Taux d\'intérêt · attentes Polymarket')}
      ${card('dv-c-mw', 'Market Watch · indice ' + code)}
      ${card('dv-c-cot dv-full', 'COT · retail, institutionnel et retail inversé')}
      ${card('dv-c-seas', 'Saisonnalité ' + code)}
      ${card('dv-c-strength', 'Force de ' + code + ' depuis l\'ouverture de la semaine')}
      ${card('dv-c-un', 'Compréhension fondamentale ' + code)}
      ${card('dv-c-note', 'Note fondamentale ' + code, noteHtml(code))}
      ${card('dv-c-speeches dv-full', 'Discours ' + code)}
    </div>`;
    const slot = (n) => page.querySelector(`[data-slot="${n}"]`);
    page.querySelector('.dv-page-img').addEventListener('error', (e) => e.target.remove());
    page.scrollTop = 0;
    if (sec.scrollTo) sec.scrollTo(0, 0);

    // 1. Données macro : même tableau que la fenêtre, une seule ligne
    const ratesCard = page.querySelector('.dv-c-rates');
    if (window.Macro && window.Macro.mount) parts.push(window.Macro.mount(slot('macro'), code, { onRate: () => ratesCard.scrollIntoView({ behavior: 'smooth', block: 'center' }) }));
    // 2. Panneaux existants déplacés
    takePanel('rates', code, slot('rates'));
    takePanel('cot', code, slot('cot'));
    const sp = document.createElement('div'); sp.className = 'dv-seas-periods';
    slot('seas').appendChild(sp);
    if (window.Seasonality && window.Seasonality.mountPeriods) parts.push(window.Seasonality.mountPeriods(sp));
    takePanel('seasonality', code, slot('seas'));
    takePanel('speeches', code, slot('speeches'));
    // 3. Historique COT retail (30 j) affiché d'office
    const hist = document.createElement('div'); hist.className = 'dv-hist';
    slot('cot').appendChild(hist);
    if (window.Retail && window.Retail.mountHist) parts.push(window.Retail.mountHist(hist, code));
    // 4. Market Watch
    const mw = document.createElement('div'); mw.className = 'dv-mw';
    slot('mw').appendChild(mw);
    if (window.FXChart) parts.push(window.FXChart.create(mw, { currency: code, name: code + ' index', big: true }));
    else mw.textContent = 'Graphique indisponible.';
    // 5. Force de la devise
    if (window.Indicator && window.Indicator.mountFx) window.Indicator.mountFx(slot('strength'), code);
    // 6. Compréhension fondamentale (+ note de la semaine, qui vient du même chargement)
    if (window.Understand && window.Understand.mount) parts.push(window.Understand.mount(slot('un'), code, 'view'));

    // Saisonnalité : dessinée seulement quand le panneau a une largeur
    if (window.Seasonality && window.Seasonality.refresh) { window.Seasonality.refresh(); setTimeout(() => window.Seasonality.refresh(), 250); }
    if (window.Rates && window.Rates.reload) window.Rates.reload();
    if (window.Cot && window.Cot.reload) window.Cot.reload();
    if (window.Retail && window.Retail.reload) window.Retail.reload();

    clearInterval(timer);
    timer = setInterval(tick, REFRESH_MS);
    updateBack();
  }

  function tick() {
    if (!engaged || document.hidden) return;
    const w = window;
    try {
      w.Macro && w.Macro.refresh();
      w.Rates && w.Rates.reload();
      w.Cot && w.Cot.reload();
      w.Retail && w.Retail.reload();
      w.Indicator && w.Indicator.reloadFx();
      w.Understand && w.Understand.reload();
      parts.forEach((p) => { if (p && p.reload) p.reload(); });
      const n = page.querySelector('[data-slot="note"]');
      if (n) n.innerHTML = noteHtml(cur);
    } catch (e) { console.warn('devise.js tick', e); }
  }

  // Remet les panneaux à leur place d'origine et nettoie ce qui a été monté
  function release() {
    clearInterval(timer); timer = null;
    parts.forEach((p) => { try { p && p.destroy && p.destroy(); } catch (e) { /* ignoré */ } });
    parts = [];
    moved.forEach((m) => {
      if (m.mark.parentNode) { m.mark.parentNode.insertBefore(m.panel, m.mark); m.mark.remove(); }
      m.panel.hidden = m.wasHidden;
    });
    moved = [];
    // la force des devises ajoutée à la page n'est plus un cas à mettre à jour
    if (page) page.innerHTML = '';
    engaged = false;
    updateBack();
  }

  function updateBack() {
    if (backBtn) backBtn.hidden = !(engaged && sec && !sec.hidden);
  }

  function close() {
    release();
    cur = null;
    if (page) page.hidden = true;
    if (grid) grid.hidden = false;
    updateBack();
  }

  function build() {
    if (built) return;
    sec = document.getElementById(PANEL_ID);
    if (!sec) return;
    built = true;
    sec.innerHTML = `<div class="calendar-toolbar"><span class="calendar-toolbar-title">Devise</span></div>
      <div class="dv-grid" role="list" aria-label="Économies">${DEVISES.map(tile).join('')}</div>
      <div class="dv-page" hidden></div>`;
    grid = sec.querySelector('.dv-grid');
    page = sec.querySelector('.dv-page');
    // image introuvable : on la retire, la case garde son dégradé
    sec.querySelectorAll('.dv-img').forEach((img) => img.addEventListener('error', () => img.remove()));
    grid.addEventListener('click', (ev) => {
      const t = ev.target.closest('.dv-tile');
      if (!t) return;
      document.dispatchEvent(new CustomEvent('fx-devise-open', { detail: { code: t.dataset.currency } }));
    });
    page.addEventListener('click', (ev) => { if (ev.target.closest('[data-dv-back]')) close(); });
    document.addEventListener('fx-understand-loaded', () => { const n = page && page.querySelector('[data-slot="note"]'); if (engaged && n) n.innerHTML = noteHtml(cur); });
    document.addEventListener('fx-devise-open', (ev) => { if (ev.detail && ev.detail.code) { from = ev.detail.from || null; engage(ev.detail.code); } });
    // Flèche de retour dans la barre du haut (à côté du burger) : revient d'où l'on vient, sinon à la grille des devises
    const ref = document.getElementById('backBtn');
    if (ref && ref.parentNode) {
      backBtn = document.createElement('button');
      backBtn.type = 'button'; backBtn.className = 'back-btn'; backBtn.id = 'dvBackBtn'; backBtn.hidden = true;
      backBtn.setAttribute('aria-label', 'Retour'); backBtn.title = 'Retour';
      backBtn.innerHTML = ref.innerHTML;
      ref.parentNode.insertBefore(backBtn, ref.nextSibling);
      backBtn.addEventListener('click', () => {
        const dest = from; from = null;
        close();
        if (dest) { const t = document.querySelector('.menu-tab[data-tab="' + dest + '"]'); if (t) t.click(); }
      });
    }
    // Quand on quitte la fenêtre, les panneaux retournent dans leurs fenêtres ; on revient sur la même devise au retour.
    if (window.MutationObserver) {
      new MutationObserver(() => {
        if (sec.hidden && engaged) { const keep = cur; release(); cur = keep; }
        else if (!sec.hidden && cur && !engaged) engage(cur);
        updateBack();
      }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  build();
  window.Devise = { list: DEVISES.map((d) => ({ code: d.code, name: d.name, country: d.country })), open: (c) => document.dispatchEvent(new CustomEvent('fx-devise-open', { detail: { code: c } })), close };
})();
