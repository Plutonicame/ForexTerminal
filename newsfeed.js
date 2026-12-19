'use strict';

/**
 * newsfeed.js
 * Fenêtres d'actualité en direct :
 *   - News Feed     : six colonnes — investingLive | FinancialJuice (annonces rouges) | Investing.com | Bloomberg | Reuters | New York Times
 *                     (Investing.com, Bloomberg, Reuters et NYT : uniquement ce qui touche les marchés / la finance mondiale, traduit)
 *   - Bank Research : FX Daily d'ING (traduit en français + lien vers l'original)
 *   - Squawk        : voix de synthèse qui lit en français les nouvelles annonces rouges de FinancialJuice + historique
 *                     (bouton d'activation aussi dans la barre de navigation, à côté de New York)
 *   - Nouveau       : tout ce qui est nouveau depuis ta dernière visite (posts de Trump, FX Daily ING, annonces, news)
 * Données : tables news_items (news-bot, press-bot), bank_research (ing-bot) et trump_posts (trump-bot).
 * Seuls des titres + liens sont repris ; ING est traduit avec un lien vers l'original.
 */
(function () {
  const FEED_WINDOW = 'tab-newsfeed';
  const BANK_WINDOW = 'tab-bankresearch';
  const SQUAWK_WINDOW = 'tab-squawk';
  const HOME_WINDOW = 'tab-4';
  const SQUAWK_URL = 'https://www.financialjuice.com/home';
  const POLL_MS = 60 * 1000;
  const FEED_HOURS = 72; // période par défaut, sans dates choisies (le week-end, 24 h ne montrait presque rien)
  const LS_RANGE = 'fxt-nf-range';

  const SRC_LABEL = { fj: 'FinancialJuice', investinglive: 'Investing Live', investing: 'Investing.com', bloomberg: 'Bloomberg', reuters: 'Reuters', nyt: 'New York Times', yahoo: 'Yahoo Finance', cnbc: 'CNBC', wsj: 'Wall Street Journal', ft: 'Financial Times' };
  // Colonnes du News Feed. red : on n'affiche que les lignes retenues par le tri (red = true).
  const SOURCES = [
    { key: 'investinglive', title: 'investingLive', sub: 'News & articles · traduits en français', red: false },
    { key: 'fj', title: 'FinancialJuice', sub: 'Annonces rouges uniquement · traduites', red: true },
    { key: 'investing', title: 'Investing.com', sub: 'Marchés & macro · traduit', red: true },
    { key: 'bloomberg', title: 'Bloomberg', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'reuters', title: 'Reuters', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'nyt', title: 'New York Times', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'yahoo', title: 'Yahoo Finance', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'cnbc', title: 'CNBC', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'wsj', title: 'Wall Street Journal', sub: 'Marchés & macro, hors actions · traduit', red: true },
    { key: 'ft', title: 'Financial Times', sub: 'Marchés & macro, hors actions · traduit', red: true },
  ];

  const busy = {};
  const signatures = {};
  let homeFilter = null;

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function safeUrl(u) { return /^https:\/\//i.test(u || '') ? u : ''; }
  function fmtTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  function fmtDay(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function fmtDateTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  }
  function dayKey(iso) { return new Date(iso).toLocaleDateString('fr-FR'); }
  function isVisible(id) {
    const p = document.getElementById(id);
    return !!p && !p.hidden && !document.hidden;
  }

  async function client() {
    if (!window.Auth || !window.Auth.isConfigured()) return null;
    const c = window.Auth.getClient();
    if (!c) return null;
    try { if (!(await window.Auth.getSession())) return null; } catch (e) { return null; }
    return c;
  }

  // Lecture protégée contre les appels simultanés ; ne redessine que si les données ont changé.
  async function guarded(key, task) {
    if (busy[key]) return;
    busy[key] = true;
    try { await task(); } catch (e) { console.warn('newsfeed.js', key, e); } finally { busy[key] = false; }
  }
  function changed(key, sig) {
    if (signatures[key] === sig) return false;
    signatures[key] = sig;
    return true;
  }

  /* ---------------- Période du News Feed (bouton calendrier) ---------------- */
  // Un clic sur le bouton ouvre le calendrier (period-calendar.js) : on clique le jour de début, puis le jour de fin
  // (même jour deux fois = ce seul jour). Le bouton « Aujourd'hui » du calendrier revient à aujourd'hui, qui est aussi
  // l'affichage par défaut à chaque ouverture de l'appli (la période choisie n'est pas conservée).
  let feedRange = null; // { from: 'AAAA-MM-JJ', to: 'AAAA-MM-JJ' } ou null = aujourd'hui
  // Tri : majeures (toute nouvelle info qui peut changer la direction des marchés), mineures (déjà connu / redit / petit),
  // interprétation (info connue, commentée ou analysée). Choix mémorisé dans ce navigateur.
  const KINDS = [
    { key: 'major', label: 'News majeures' },
    { key: 'minor', label: 'News mineures' },
    { key: 'interp', label: 'Interprétation' },
  ];
  const LS_KIND = 'fxt-nf-kind';
  // Plusieurs tris possibles en même temps (un clic active, un clic de plus désactive). Aucun actif = pas de tri.
  let feedKinds = new Set(['major']);
  try {
    const raw = localStorage.getItem(LS_KIND);
    const list = raw && raw[0] === '[' ? JSON.parse(raw) : (raw ? [raw] : null);
    if (Array.isArray(list)) feedKinds = new Set(list.filter((v) => KINDS.some((k) => k.key === v)));
  } catch (e) { /* ignore */ }
  // Devise affichée (comme la barre de la fenêtre Calendar) : ALL ou une des 8 devises.
  const FEED_CCYS = ['USD', 'EUR', 'JPY', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD'];
  let feedCcy = 'ALL';
  let feedCal = null;
  try { localStorage.removeItem(LS_RANGE); } catch (e) { /* ignore */ } // ancienne version : période mémorisée

  const dmy = (v) => { const [y, m, d] = String(v).split('-'); return `${d}/${m}/${y}`; };
  const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // bornes de la période choisie : { since, until (ISO), label }
  function rangeBounds() {
    if (feedRange) {
      const a = new Date(feedRange.from + 'T00:00:00');
      const b = new Date(feedRange.to + 'T23:59:59.999');
      if (!Number.isNaN(a.getTime()) && !Number.isNaN(b.getTime())) {
        const today = ymdLocal(new Date());
        const label = feedRange.from === feedRange.to ? (feedRange.from === today ? "Aujourd'hui" : dmy(feedRange.from)) : `${dmy(feedRange.from)} → ${dmy(feedRange.to)}`;
        return { since: a.toISOString(), until: b.toISOString(), label };
      }
    }
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    return { since: d0.toISOString(), until: new Date(Date.now() + 3600e3).toISOString(), label: "Aujourd'hui" };
  }

  function syncRangeUi() { /* plus de choix de période */ }

  function setRange(r) {
    feedRange = r;
    signatures.feed = null;
    syncRangeUi();
    loadFeed();
  }

  /* ---------------- Casque : lecture à voix haute de toutes les news d'une colonne ---------------- */
  const feedRows = {};
  const reader = { key: null, token: 0 };
  function spokenTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const h = d.getHours(); const m = d.getMinutes();
    const hs = h === 0 ? 'minuit' : h === 12 ? 'midi' : `${h} heure${h > 1 ? 's' : ''}`;
    return m ? `${hs} ${m}` : hs;
  }
  function syncListenUi() {
    document.querySelectorAll('[data-nf-listen]').forEach((b) => {
      const on = reader.key === b.dataset.nfListen;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  function stopReading() {
    reader.token++; reader.key = null;
    if (reader.clear) reader.clear();
    if (canSpeak()) window.speechSynthesis.cancel();
    syncListenUi();
  }
  // Surlignage de la news lue : retrouvé par identifiant, car la liste est redessinée quand de nouvelles news arrivent
  let readingId = null; let readingKey = null;
  function applyReading(scroll) {
    document.querySelectorAll('.nf-row--reading').forEach((x) => x.classList.remove('nf-row--reading'));
    if (readingId == null) return;
    const box = document.querySelector(`[data-nf="${readingKey}"]`);
    const el = box ? Array.from(box.querySelectorAll('.nf-row[data-rid]')).find((x) => x.dataset.rid === readingId) : null;
    if (!el) return;
    el.classList.add('nf-row--reading');
    if (scroll) { try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* ignoré */ } }
  }
  async function startReading(key) {
    if (!canSpeak()) { alert('Ce navigateur ne sait pas lire à voix haute.'); return; }
    const src = SOURCES.find((s) => s.key === key);
    const rows = feedRows[key] || [];
    if (reader.clear) reader.clear();
    window.speechSynthesis.cancel();
    const token = ++reader.token; reader.key = key;
    syncListenUi();
    if (!squawk.voice) pickVoice();
    // Titres sans traduction en base (investingLive...) : traduits en français avant la lecture
    await trMany(rows.filter((r) => !r.title_fr).map((r) => r.title));
    if (token !== reader.token) return;
    const items = [];
    const say = (text, lang, id) => { if (text) items.push({ text, lang: lang || 'fr-FR', id: id == null ? null : id }); };
    if (!rows.length) say(`Aucune news de ${src.title} pour le moment.`);
    // Du plus ancien au plus récent (l'affichage, lui, va du plus récent au plus ancien)
    let lastDay = '';
    let first = true;
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const dk = dayKey(r.published_at);
      if (first) say(`News de ${src.title} du ${fmtDay(r.published_at)}.`);
      else if (dk !== lastDay) say(`Le ${fmtDay(r.published_at)}.`);
      first = false;
      lastDay = dk;
      const fr = r.title_fr || trCache.get(r.title);
      if (fr) say(`${spokenTime(r.published_at)}. ${fr}`, 'fr-FR', r.id);
      else { say(spokenTime(r.published_at) + '.', 'fr-FR', r.id); say(r.title, 'en-US', r.id); } // traduction indisponible : original
    }
    let idx = 0;
    const mark = (id) => { readingId = id; readingKey = id == null ? null : key; applyReading(id != null); };
    reader.clear = () => mark(null);
    const next = () => {
      if (token !== reader.token) { mark(null); return; }
      if (idx >= items.length) { mark(null); reader.key = null; syncListenUi(); return; }
      const it = items[idx++];
      mark(it.id);
      try {
        const u = new SpeechSynthesisUtterance(it.text);
        u.lang = it.lang; u.rate = 1.05; u.volume = squawk.vol;
        const voices = window.speechSynthesis.getVoices() || [];
        const v = it.lang === 'fr-FR' ? squawk.voice : voices.find((x) => /^en[-_]US/i.test(x.lang)) || voices.find((x) => /^en/i.test(x.lang));
        if (v) u.voice = v;
        u.onend = next; u.onerror = next;
        window.speechSynthesis.speak(u);
      } catch (e) { next(); }
    };
    next();
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('[data-nf-listen]');
    if (!b) return;
    if (reader.key === b.dataset.nfListen) stopReading(); else startReading(b.dataset.nfListen);
  });

  /* ---------------- News Feed ---------------- */
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('[data-nf-kind]');
    if (!b) return;
    const k = b.dataset.nfKind;
    if (feedKinds.has(k)) feedKinds.delete(k); else feedKinds.add(k);
    try { localStorage.setItem(LS_KIND, JSON.stringify([...feedKinds])); } catch (e) { /* ignore */ }
    document.querySelectorAll('[data-nf-kind]').forEach((x) => x.setAttribute('aria-pressed', String(feedKinds.has(x.dataset.nfKind))));
    signatures.feed = null;
    loadFeed();
  });
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('#tab-newsfeed .currency-card[data-currency]');
    if (!b || b.dataset.currency === feedCcy) return;
    feedCcy = b.dataset.currency;
    document.querySelectorAll('#tab-newsfeed .currency-card').forEach((x) => {
      const on = x.dataset.currency === feedCcy;
      x.classList.toggle('is-active', on);
      x.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    b.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    signatures.feed = null;
    loadFeed();
  });
  function ensureFeedLayout() {
    const sec = document.getElementById(FEED_WINDOW);
    if (!sec) return null;
    if (!sec.querySelector('.nf-grid')) {
      sec.innerHTML = `
        <div class="currency-bar" role="tablist" aria-label="Devises">${['ALL'].concat(FEED_CCYS).map((c) => `<button type="button" class="currency-card${c === feedCcy ? ' is-active' : ''}" role="tab" data-currency="${c}" aria-selected="${c === feedCcy}">${c === 'ALL' ? 'All' : c}</button>`).join('')}</div>
        <div class="calendar-toolbar nf-toolbar">
          <span class="calendar-toolbar-title">News Feed</span>
          <div class="calendar-toolbar-tools">
            <div class="nf-kinds" role="group" aria-label="Trier les news">${KINDS.map((k) => `<button type="button" class="nf-kind-btn" data-nf-kind="${k.key}" aria-pressed="${feedKinds.has(k.key)}">${k.label}</button>`).join('')}</div>
          </div>
        </div>
        <div class="nf-grid">${SOURCES.map((x) => `
          <section class="nf-col" aria-label="${esc(x.title)}">
            <header class="nf-col-head"><div class="nf-col-text"><span class="nf-col-title">${esc(x.title)}</span><span class="nf-col-sub">${esc(x.sub)}</span></div><button type="button" class="nf-listen" data-nf-listen="${x.key}" aria-pressed="false" title="Écouter toutes les news de ${esc(x.title)}" aria-label="Écouter toutes les news de ${esc(x.title)}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M3 14h3a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2z"/><path d="M21 14h-3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h1a2 2 0 0 0 2-2z"/></svg></button></header>
            <div class="nf-list" data-nf="${x.key}"><p class="nf-empty">Chargement…</p></div>
          </section>`).join('')}
        </div>`;
    }
    return sec;
  }

  /* ---------- pop-up d'une news : infos + résumé en français (quand la page d'origine est lisible) ---------- */
  let popEl = null; let popToken = 0;
  function closePop() { if (popEl) { popEl.remove(); popEl = null; } popToken += 1; document.querySelectorAll('[data-see].is-active').forEach((b) => b.classList.remove('is-active')); }
  async function openPop(a) {
    closePop();
    const tok = popToken;
    const id = a.dataset.nid; const href = a.getAttribute('href');
    popEl = document.createElement('div');
    popEl.className = 'nf-pop';
    const when = new Date(a.dataset.at); const whenTxt = isNaN(when) ? '' : `${fmtDay(a.dataset.at)} · ${fmtTime(a.dataset.at)}`;
    popEl.innerHTML = `<div class="nf-pop-card" role="dialog" aria-modal="true">
      <button type="button" class="nf-pop-x" aria-label="Fermer">×</button>
      <p class="nf-pop-meta">${esc(a.dataset.src)}${a.dataset.feed ? ' · ' + esc(a.dataset.feed) : ''}${whenTxt ? ' · ' + esc(whenTxt) : ''}</p>
      <h3 class="nf-pop-title">${esc(a.dataset.ttl)}</h3>
      ${a.dataset.orig ? `<p class="nf-pop-orig">${esc(a.dataset.orig)}</p>` : ''}
      <div class="nf-pop-body"><p class="nf-pop-wait">Lecture de l'article et résumé en français…</p></div>
      <div class="nf-pop-foot"><a class="nf-pop-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Ouvrir l'article d'origine ↗</a></div></div>`;
    document.body.appendChild(popEl);
    popEl.addEventListener('click', (ev) => { if (ev.target === popEl || ev.target.closest('.nf-pop-x')) closePop(); });
    const body = popEl.querySelector('.nf-pop-body');
    try {
      const c = await client();
      const { data, error } = await c.functions.invoke('article-summary', { body: { id } });
      if (tok !== popToken) return;
      if (error) throw error;
      if (data && data.status === 'ok') {
        body.innerHTML = String(data.summary).split(/\n+/).filter(Boolean).map((t) => `<p>${esc(t)}</p>`).join('') + '<p class="nf-pop-note">Résumé automatique en français (l\'article n\'est pas recopié).</p>';
      } else {
        body.innerHTML = `<p class="nf-pop-wait">Pas de résumé pour cette news : ${esc((data && data.reason) || 'article indisponible')} Utilisez le lien ci-dessous pour la lire sur le site d'origine.</p>`;
      }
    } catch (e) {
      if (tok === popToken) body.innerHTML = '<p class="nf-pop-wait">Résumé indisponible pour le moment. Utilisez le lien ci-dessous pour lire l\'article d\'origine.</p>';
    }
  }
  // « Voir la news » (NYT, Bloomberg, Reuters, Investing.com, investingLive) : image, titre et texte en français (Google Traduction)
  const ART_SOURCES = new Set(['nyt', 'bloomberg', 'reuters', 'investing', 'investinglive', 'yahoo', 'cnbc', 'wsj', 'ft']);
  async function openArticle(d) {
    closePop();
    if (d.btn) d.btn.classList.add('is-active'); // bouton « sélectionné » tant que la news est ouverte
    const tok = popToken;
    popEl = document.createElement('div');
    popEl.className = 'nf-pop';
    const when = new Date(d.at); const whenTxt = isNaN(when) ? '' : `${fmtDay(d.at)} · ${fmtTime(d.at)}`;
    const href = safeUrl(d.href);
    popEl.innerHTML = `<div class="nf-pop-card" role="dialog" aria-modal="true">
      <button type="button" class="nf-pop-x" aria-label="Fermer">×</button>
      <p class="nf-pop-meta">${esc(d.src)}${d.feed ? ' · ' + esc(d.feed) : ''}${whenTxt ? ' · ' + esc(whenTxt) : ''}</p>
      <div class="nf-pop-img-wrap" hidden></div>
      <h3 class="nf-pop-title">${esc(d.ttl)}</h3>
      <p class="nf-pop-orig" hidden></p>
      <div class="nf-pop-body"><p class="nf-pop-wait">Chargement de la news…</p></div>
      ${href ? `<div class="nf-pop-foot"><a class="nf-pop-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Voir sur le site ↗</a></div>` : ''}</div>`;
    document.body.appendChild(popEl);
    popEl.addEventListener('click', (ev) => { if (ev.target === popEl || ev.target.closest('.nf-pop-x')) closePop(); });
    const body = popEl.querySelector('.nf-pop-body');
    try {
      const c = await client();
      const { data, error } = await c.functions.invoke('article-view', { body: { id: d.nid } });
      if (tok !== popToken) return;
      if (error) throw error;
      const a = data && data.article;
      if (!a) throw new Error('vide');
      if (a.image) {
        const w = popEl.querySelector('.nf-pop-img-wrap');
        w.innerHTML = `<img class="nf-pop-img" alt="" referrerpolicy="no-referrer" src="${esc(a.image)}">`;
        w.hidden = false;
        w.querySelector('img').addEventListener('error', () => { w.hidden = true; });
      }
      let paras = Array.isArray(a.paragraphs) ? a.paragraphs.filter(Boolean) : [];
      let titleFr = a.title_fr;
      if (a.translated === false) {
        // le serveur n'a pas pu traduire : on traduit ici (Google Traduction depuis le navigateur)
        const [t2, ...p2] = await Promise.all([trLong(a.title || ''), ...paras.map(trLong)]);
        if (tok !== popToken) return;
        if (t2) titleFr = t2;
        if (p2.length && p2.every(Boolean)) { paras = p2; a.translated = true; }
      }
      if (titleFr) popEl.querySelector('.nf-pop-title').textContent = titleFr;
      body.innerHTML = paras.map((t) => `<p>${esc(t)}</p>`).join('')
        + (a.note ? `<p class="nf-pop-note">${esc(a.note)}</p>` : '')
        + (!paras.length && !a.note ? '<p class="nf-pop-wait">Aucun texte disponible pour cette news.</p>' : '')
        + (paras.length && a.translated === false ? '<p class="nf-pop-note">Traduction momentanément indisponible : ferme et rouvre la news pour réessayer.</p>' : '');
    } catch (e) {
      if (tok === popToken) body.innerHTML = '<p class="nf-pop-wait">News indisponible pour le moment. Utilise « Voir sur le site ».</p>';
    }
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('[data-see]');
    if (!b) return;
    ev.preventDefault();
    openArticle({ btn: b, nid: b.dataset.see, src: b.dataset.src, feed: b.dataset.feed, at: b.dataset.at, ttl: b.dataset.ttl, href: b.dataset.href });
  });

  document.addEventListener('click', (ev) => {
    if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const a = ev.target.closest && ev.target.closest('a.nf-title[data-nid]');
    if (!a || a.dataset.art) return;
    ev.preventDefault(); openPop(a);
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closePop(); });

  /* Titres sans traduction en base (robot en retard, quota) : traduits ici avec Google Traduction, gardés en mémoire */
  const LS_TR = 'fxt-tr-fr';
  const trCache = (() => { try { return new Map(JSON.parse(localStorage.getItem(LS_TR) || '[]')); } catch (e) { return new Map(); } })();
  function trSave() {
    try { localStorage.setItem(LS_TR, JSON.stringify([...trCache].slice(-600))); } catch (e) { /* stockage indisponible */ }
  }
  async function trOne(text) {
    if (trCache.has(text)) return trCache.get(text);
    try {
      const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=fr&dt=t&q=' + encodeURIComponent(text));
      if (!r.ok) return null;
      const d = await r.json();
      const out = d[0].map((c) => c[0]).join('').trim();
      if (out) { trCache.set(text, out); return out; }
    } catch (e) { /* hors ligne ou bloqué : on garde l'original */ }
    return null;
  }
  async function trFill(root) {
    const els = [...(root || document).querySelectorAll('[data-need-tr]')];
    if (!els.length) return;
    const texts = [...new Set(els.map((e) => e.textContent.trim()).filter(Boolean))];
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < texts.length) { const t = texts[i++]; await trOne(t); }
    }));
    els.forEach((e) => {
      const fr = trCache.get(e.textContent.trim());
      if (!fr) return;
      e.textContent = fr;
      if (e.dataset.ttl !== undefined) e.dataset.ttl = fr;
      e.removeAttribute('data-need-tr');
    });
    trSave();
  }

  // Traduit une liste de textes (4 à la fois) et les garde en mémoire
  async function trMany(texts) {
    const list = [...new Set(texts.map((t) => String(t || '').trim()).filter(Boolean))].filter((t) => !trCache.has(t));
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < list.length) { const t = list[i++]; await trOne(t); }
    }));
    if (list.length) trSave();
  }
  // Texte long : découpé par phrases (Google Traduction limite la taille d'une requête)
  async function trLong(text) {
    const t = String(text || '').trim();
    if (!t) return t;
    const chunks = []; let cur = '';
    t.split(/(?<=[.!?])\s+/).forEach((sn) => {
      if ((cur + ' ' + sn).length > 1200 && cur) { chunks.push(cur); cur = sn; } else cur = cur ? cur + ' ' + sn : sn;
    });
    if (cur) chunks.push(cur);
    const out = [];
    for (const c of chunks) { const r = await trOne(c.slice(0, 1500)); if (!r) return null; out.push(r); }
    return out.join(' ');
  }

  function renderRows(rows, kind) {
    if (!rows.length) return '<p class="nf-empty">Rien pour le moment.</p>';
    let html = '';
    let lastDay = '';
    rows.forEach((r) => {
      const dk = dayKey(r.published_at);
      if (dk !== lastDay) { lastDay = dk; html += `<p class="nf-day">${esc(fmtDay(r.published_at))}</p>`; }
      const url = safeUrl(r.url);
      const title = r.title_fr || r.title;
      const tag = kind === 'mixed' ? `<span class="nf-tag">${esc(SRC_LABEL[r.source] || r.source)}</span>`
        : kind === 'fj' ? '<span class="nf-tag nf-tag--red">Rouge</span>' : (r.feed ? `<span class="nf-tag">${esc(r.feed)}</span>` : '');
      const orig = r.title_fr && r.title_fr !== r.title ? `<span class="nf-orig">${esc(r.title)}</span>` : '';
      const body = url
        ? `<a class="nf-title"${r.title_fr ? '' : ' data-need-tr="1"'} href="${esc(url)}" target="_blank" rel="noopener noreferrer" data-nid="${esc(r.id)}"${ART_SOURCES.has(r.source) ? ' data-art="1"' : ''} data-src="${esc(SRC_LABEL[r.source] || r.source || '')}" data-feed="${esc(r.feed || '')}" data-at="${esc(r.published_at)}" data-orig="${esc(r.title_fr && r.title_fr !== r.title ? r.title : '')}" data-ttl="${esc(title)}">${esc(title)}</a>`
        : `<span class="nf-title"${r.title_fr ? '' : ' data-need-tr="1"'}>${esc(title)}</span>`;
      const see = url && ART_SOURCES.has(r.source) ? `<button type="button" class="nf-see" data-see="${esc(r.id)}" data-src="${esc(SRC_LABEL[r.source] || r.source || '')}" data-feed="${esc(r.feed || '')}" data-at="${esc(r.published_at)}" data-ttl="${esc(title)}" data-href="${esc(url)}">Voir la news</button>` : '';
      html += `<div class="nf-row${r.top ? ' nf-row--top' : ''}" data-rid="${esc(r.id)}"${r.top ? ' title="Dans l\'onglet Nouveau et lue par le Squawk"' : ''}><span class="nf-time">${esc(fmtTime(r.published_at))}</span><div class="nf-body">${tag}${body}${orig}${see}</div></div>`;
    });
    return html;
  }

  async function loadFeed() {
    await guarded('feed', async () => {
      const sec = ensureFeedLayout();
      const c = await client();
      if (!sec || !c) return;
      const { since, until } = rangeBounds();
      const res = await Promise.all(SOURCES.map((x) => {
        let q = c.from('news_items').select('id,source,feed,title,title_fr,url,published_at,top').eq('source', x.key).gte('published_at', since).lt('published_at', until);
        if (x.red) q = q.eq('red', true);
        if (feedKinds.size && feedKinds.size < KINDS.length) {
          const conds = [...feedKinds].map((k) => 'kind.eq.' + k);
          if (feedKinds.has('minor')) conds.push('kind.is.null');
          q = q.or(conds.join(','));
        }
        if (feedCcy !== 'ALL') q = q.contains('ccys', [feedCcy]);
        return q.order('published_at', { ascending: false }).limit(500);
      }));
      const bad = res.find((r) => r.error);
      if (bad) throw bad.error;
      SOURCES.forEach((x, i) => { feedRows[x.key] = res[i].data || []; });
      const sig = res.map((r) => (r.data || []).map((d) => d.id + (d.title_fr ? 1 : 0)).join('|')).join('#') + '@' + since + '#' + [...feedKinds].sort().join('+') + '#' + feedCcy;
      if (!changed('feed', sig)) return;
      SOURCES.forEach((x, i) => {
        const box = sec.querySelector(`[data-nf="${x.key}"]`);
        if (box) box.innerHTML = renderRows(res[i].data || [], x.key);
      });
      applyReading(false);
      trFill(sec);
    });
  }

  /* ---------------- Bank Research ---------------- */
  const BR_CUR = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD'];
  // Texte du FX Daily -> introduction + un bloc par sous-titre (une devise ou un thème), bien séparés
  function bankSections(text) {
    const paras = String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter((p) => p && !/^(Share|Partager)\b.*LinkedIn/i.test(p) && !/\.st0 \{/.test(p));
    const body = (p) => (p.startsWith('- ') ? `<p class="br-li">• ${esc(p.slice(2))}</p>` : `<p>${esc(p)}</p>`);
    let lede = ''; const secs = []; let cur = null;
    paras.forEach((p) => {
      if (p.startsWith('## ')) { cur = { head: p.slice(3).trim(), html: '' }; secs.push(cur); }
      else if (cur) cur.html += body(p);
      else lede += body(p);
    });
    const head = (h) => {
      const m = h.match(/^([^:：]{2,16}?)\s*[:：]\s*(.+)$/);
      const code = m ? m[1].trim() : '';
      const isCur = BR_CUR.includes(code.toUpperCase());
      return { code, isCur, title: m ? m[2].trim() : h };
    };
    return (lede ? `<div class="br-lede">${lede}</div>` : '')
      + secs.map((x) => {
        const h = head(x.head);
        const badge = h.code ? `<span class="br-badge${h.isCur ? ' br-badge--cur' : ''}"${h.isCur ? ` style="--br-cur:var(--fxs-${h.code.toLowerCase()}, var(--br-badge-bg))"` : ''}>${esc(h.isCur ? h.code.toUpperCase() : h.code)}</span>` : '';
        return `<section class="br-sec"><div class="br-sec-head">${badge}<h4 class="br-sec-title">${esc(h.title)}</h4></div>${x.html}</section>`;
      }).join('');
  }

  function bankCard(r, i) {
    const url = safeUrl(r.url);
    const done = !!r.analyzed_at;
    const bullets = Array.isArray(r.summary) ? r.summary : [];
    const openNow = i === 0 && done && r.text_fr; // le plus récent s'affiche en entier
    return `
    <article class="br-card" data-br="${esc(r.id)}">
      <div class="br-head"><span class="br-bank">${esc(r.bank)} · FX Daily</span><span class="br-date">${esc(fmtDateTime(r.published_at))}</span></div>
      <h3 class="br-title">${esc((done && r.title_fr) || r.title)}</h3>
      ${done && r.title_fr ? `<p class="br-orig">${esc(r.title)}</p>` : ''}
      ${bullets.length ? `<div class="br-key"><p class="br-key-title">Points clés</p><ul class="br-bullets">${bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>` : ''}
      ${done ? '' : '<p class="br-pending">Traduction en cours…</p>'}
      <div class="br-actions">
        ${done && r.text_fr ? `<button type="button" class="speech-btn" data-br-toggle aria-expanded="${openNow ? 'true' : 'false'}">${openNow ? 'Masquer' : 'Lire en français'}</button>` : ''}
        ${url ? `<a class="br-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Article original (ING Think)</a>` : ''}
      </div>
      ${done && r.text_fr ? `<div class="br-text"${openNow ? '' : ' hidden'}>${bankSections(r.text_fr)}</div>` : ''}
    </article>`;
  }

  async function loadBank() {
    await guarded('bank', async () => {
      const sec = document.getElementById(BANK_WINDOW);
      const c = await client();
      if (!sec || !c) return;
      if (!sec.querySelector('.br-list')) {
        sec.innerHTML = `
          <div class="calendar-toolbar"><span class="calendar-toolbar-title">Bank Research</span></div>
          <div class="br-list"><p class="nf-empty">Chargement…</p></div>`;
        sec.addEventListener('click', (event) => {
          const btn = event.target.closest('[data-br-toggle]');
          if (!btn) return;
          const box = btn.closest('.br-card').querySelector('.br-text');
          const open = box.hidden;
          box.hidden = !open;
          btn.setAttribute('aria-expanded', String(open));
          btn.textContent = open ? 'Masquer' : 'Lire en français';
        });
      }
      const { data, error } = await c.from('bank_research')
        .select('id,bank,title,title_fr,url,published_at,text_fr,summary,analyzed_at')
        .order('published_at', { ascending: false }).limit(15);
      if (error) throw error;
      const sig = (data || []).map((r) => r.id + (r.analyzed_at ? 1 : 0)).join('|');
      if (!changed('bank', sig)) return;
      // On garde ouvertes les notes que l'utilisateur est en train de lire.
      const open = new Set([...sec.querySelectorAll('.br-card')].filter((el) => el.querySelector('.br-text:not([hidden])')).map((el) => el.dataset.br));
      const list = sec.querySelector('.br-list');
      list.innerHTML = (data || []).length ? data.map((r, i) => bankCard(r, i)).join('') : '<p class="nf-empty">Aucun FX Daily pour le moment. Le prochain apparaîtra ici dès sa publication le matin.</p>';
      open.forEach((id) => {
        const card = [...list.querySelectorAll('.br-card')].find((el) => el.dataset.br === id);
        const box = card && card.querySelector('.br-text');
        const btn = card && card.querySelector('[data-br-toggle]');
        if (box && btn) { box.hidden = false; btn.setAttribute('aria-expanded', 'true'); btn.textContent = 'Masquer'; }
      });
    });
  }

  /* ---------------- Squawk : voix de synthèse + historique ---------------- */
  // Lit à voix haute, en français, chaque nouvelle news « top » (celles de l'onglet Nouveau, toutes sources) déjà traduite par les robots.
  // La vraie voix du squawk FinancialJuice est un flux propriétaire : impossible de l'intégrer ou de la transcrire ici.
  const LS_SQUAWK = 'fxt-squawk-on';
  const LS_VOL = 'fxt-squawk-vol';
  const squawk = { vol: 1, on: false, primed: false, spoken: new Set(), timer: null, voice: null, status: '' };

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* stockage indisponible */ } }
  const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

  function pickVoice() {
    if (!canSpeak()) return null;
    const list = window.speechSynthesis.getVoices() || [];
    const fr = list.filter((v) => /^fr/i.test(v.lang));
    squawk.voice = fr.find((v) => /fr[-_]FR/i.test(v.lang) && !v.localService) || fr.find((v) => /fr[-_]FR/i.test(v.lang)) || fr[0] || null;
    return squawk.voice;
  }

  function speak(text) {
    if (!canSpeak() || !text) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'fr-FR';
      if (squawk.voice || pickVoice()) u.voice = squawk.voice;
      u.rate = 1.05;
      u.volume = squawk.vol;
      window.speechSynthesis.speak(u);
    } catch (e) { console.warn('squawk', e); }
  }

  function syncSquawkUi() {
    const nav = document.getElementById('squawkToggle');
    if (nav) {
      nav.setAttribute('aria-pressed', String(squawk.on));
      nav.classList.toggle('is-on', squawk.on);
      nav.title = squawk.on ? 'Squawk activé (clic = couper · clic droit = volume)' : 'Squawk coupé (clic = activer · clic droit = volume)';
    }
    const btn = document.querySelector('[data-sq-toggle]');
    if (btn) { btn.textContent = squawk.on ? 'Couper la voix' : 'Activer la voix'; btn.classList.toggle('is-on', squawk.on); }
    const st = document.querySelector('[data-sq-status]');
    if (st) st.textContent = squawk.status || (squawk.on ? 'Voix activée : news importantes, données éco publiées et posts de Trump sont lus en français.' : 'Voix coupée.');
  }

  const CUR_FR = { USD: 'dollar américain', EUR: 'euro', JPY: 'yen', GBP: 'livre sterling', CHF: 'franc suisse', CAD: 'dollar canadien', AUD: 'dollar australien', NZD: 'dollar néo-zélandais' };
  const spokenText = (v) => (v === null || v === undefined || String(v).trim() === '' ? 'non communiqué' : String(v).trim());

  function eventSentence(ev) {
    const cal = window.FXT_Calendar;
    const title = cal ? cal.title(ev.title) : ev.title;
    return `${CUR_FR[ev.currency] || ev.currency} : ${title}. Sortie ${spokenText(ev.actual)}. Prévision ${spokenText(ev.forecast_mid)}. Précédent ${spokenText(ev.previous)}.`;
  }

  // Squawk : news importantes + données éco publiées + posts de Trump. Rattrape aussi ce qui est tombé pendant que l'app dormait en arrière-plan.
  async function squawkPoll(first) {
    const c = await client();
    if (!c) return;
    const now = Date.now();
    const wasPrimed = squawk.primed;
    const since = new Date(Math.min(now - 10 * 60 * 1000, wasPrimed && squawk.lastPoll ? squawk.lastPoll - 60 * 1000 : now)).toISOString();
    const cal = window.FXT_Calendar;
    const [nRes, tRes, eRes] = await Promise.all([
      c.from('news_items').select('id,title,title_fr,published_at').eq('top', true).gte('published_at', since).order('published_at', { ascending: true }).limit(40),
      c.from('trump_posts').select('id,posted_at,text_en,text_fr,title_fr,stars').gte('posted_at', since).gte('stars', 2).order('posted_at', { ascending: true }).limit(20),
      c.from('calendar_events').select('currency,title,impact,previous,forecast_mid,actual,event_time').in('impact', cal ? cal.impacts() : ['high', 'medium']).gte('event_time', new Date(now - 6 * 3600 * 1000).toISOString()).lte('event_time', new Date(now + 3600 * 1000).toISOString()).order('event_time', { ascending: true }).limit(60),
    ]);
    squawk.lastPoll = now;
    const queue = [];
    (nRes.data || []).forEach((r) => {
      const k = 'n' + r.id;
      if (squawk.spoken.has(k) || squawk.spoken.has(r.id)) return;
      squawk.spoken.add(k);
      queue.push({ at: Date.parse(r.published_at), text: r.title_fr || r.title });
    });
    (tRes.data || []).forEach((r) => {
      const k = 't' + r.id;
      if (squawk.spoken.has(k)) return;
      squawk.spoken.add(k);
      const body = String(r.title_fr || r.text_fr || r.text_en || '').replace(/https?:\/\/\S+/g, '').trim().slice(0, 300);
      if (body) queue.push({ at: Date.parse(r.posted_at), text: 'Trump : ' + body });
    });
    let evs = eRes.data || [];
    if (cal && cal.keep) evs = cal.keep(evs);
    evs.filter((ev) => ev.actual !== null && ev.actual !== undefined && String(ev.actual).trim() !== '').forEach((ev) => {
      const k = `e${ev.currency}|${ev.title}|${ev.event_time}|${ev.actual}`;
      if (squawk.spoken.has(k)) return;
      squawk.spoken.add(k);
      queue.push({ at: Date.parse(ev.event_time), text: eventSentence(ev) });
    });
    if (first || !wasPrimed) { squawk.primed = true; return; } // à l'activation : on ne relit pas ce qui est déjà tombé
    squawk.primed = true;
    queue.sort((x, y) => x.at - y.at).slice(-8).forEach((q) => speak(q.text));
  }

  /* Arrière-plan : un son silencieux en boucle + session média gardent la lecture active quand l'app n'est plus au premier plan. */
  let keepAudio = null;
  function silentWavUrl() {
    const n = 8000; const buf = new ArrayBuffer(44 + n * 2); const dv = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i += 1) dv.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function startKeepAlive() {
    try {
      if (!keepAudio) { keepAudio = new Audio(silentWavUrl()); keepAudio.loop = true; keepAudio.volume = 0.01; keepAudio.setAttribute('playsinline', ''); }
      const p = keepAudio.play(); if (p && p.catch) p.catch(() => {});
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'Squawk FXT', artist: 'Forex Terminal', album: 'News, données éco et Trump' });
        navigator.mediaSession.playbackState = 'playing';
        navigator.mediaSession.setActionHandler('pause', () => setSquawk(false, false));
        navigator.mediaSession.setActionHandler('stop', () => setSquawk(false, false));
        navigator.mediaSession.setActionHandler('play', () => setSquawk(true, false));
      }
    } catch (e) { console.warn('squawk keepalive', e); }
  }
  function stopKeepAlive() {
    try { if (keepAudio) keepAudio.pause(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none'; } catch (e) { /* ignoré */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (!squawk.on) return;
    startKeepAlive();
    if (canSpeak()) window.speechSynthesis.resume();
    squawkPoll(false);
  });
  // Chrome met parfois la synthèse en pause au bout d'un moment : on la relance
  setInterval(() => { if (squawk.on && canSpeak() && window.speechSynthesis.speaking) window.speechSynthesis.resume(); }, 10000);

  function setSquawk(on, byUser) {
    if (on && !canSpeak()) { squawk.status = 'Ce navigateur ne sait pas lire à voix haute.'; squawk.on = false; syncSquawkUi(); return; }
    squawk.on = on;
    squawk.primed = false;
    squawk.status = '';
    lsSet(LS_SQUAWK, on ? '1' : '0');
    clearInterval(squawk.timer);
    squawk.timer = null;
    if (on) {
      pickVoice();
      if (byUser) speak('Squawk activé.'); // ce premier son, déclenché par un clic, débloque la voix du navigateur
      startKeepAlive();
      squawkPoll(true);
      squawk.timer = setInterval(() => squawkPoll(false), 15 * 1000);
    } else {
      stopKeepAlive();
      if (canSpeak()) window.speechSynthesis.cancel();
    }
    syncSquawkUi();
  }

  async function loadSquawkHistory() {
    await guarded('squawk', async () => {
      const box = document.querySelector('[data-sq-history]');
      const c = await client();
      if (!box || !c) return;
      const since = new Date(Date.now() - FEED_HOURS * 3600 * 1000).toISOString();
      const { data, error } = await c.from('news_items').select('id,source,feed,title,title_fr,url,published_at,top').eq('top', true).gte('published_at', since).order('published_at', { ascending: false }).limit(150);
      if (error) throw error;
      const sig = (data || []).map((r) => r.id + (r.title_fr ? 1 : 0)).join('|');
      if (!changed('squawk', sig)) return;
      box.innerHTML = renderRows(data || [], 'mixed');
      trFill(box);
    });
  }

  function buildSquawk() {
    const sec = document.getElementById(SQUAWK_WINDOW);
    if (!sec) return;
    if (!sec.querySelector('.sq-card')) {
      sec.innerHTML = `
        <div class="calendar-toolbar"><span class="calendar-toolbar-title">Squawk</span></div>
        <div class="sq-card">
          <p class="sq-title">Squawk en français</p>
          <p class="sq-text">Chaque nouvelle news importante de l'onglet Nouveau (FinancialJuice, Investing Live, Investing.com, Bloomberg, Reuters, New York Times) est lue à voix haute, en français, dès qu'elle est triée et traduite (en général dans la minute qui suit). Ce qui a été lu reste en historique ci-dessous. Le même bouton existe dans la barre du haut, à côté de New York.</p>
          <div class="sq-actions">
            <button type="button" class="sq-btn" data-sq-toggle>Activer la voix</button>
            <button type="button" class="sq-btn" data-sq-test>Tester la voix</button>
            <a class="sq-btn" href="${SQUAWK_URL}" target="_blank" rel="noopener noreferrer">Squawk FinancialJuice d'origine</a>
          </div>
          <p class="sq-status" data-sq-status></p>
        </div>
        <div class="nf-col sq-history"><header class="nf-col-head"><span class="nf-col-title">Historique</span><span class="nf-col-sub">News importantes lues · du plus récent au plus ancien</span></header>
          <div class="nf-list" data-sq-history><p class="nf-empty">Chargement…</p></div></div>`;
      sec.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-sq-toggle]')) setSquawk(!squawk.on, true);
        else if (ev.target.closest('[data-sq-test]')) { pickVoice(); speak('Test du squawk. Les annonces seront lues ainsi, en français.'); }
      });
    }
    syncSquawkUi();
  }

  function initVolume(nav) {
    const v = parseFloat(lsGet(LS_VOL));
    if (v >= 0 && v <= 1) squawk.vol = v;
    const pop = document.createElement('div');
    pop.className = 'sq-vol'; pop.hidden = true;
    pop.innerHTML = '<span class="sq-vol-ico">🔈</span><input type="range" min="0" max="100" step="1" aria-label="Volume du Squawk"><span class="sq-vol-val"></span>';
    document.body.appendChild(pop);
    const rng = pop.querySelector('input'); const val = pop.querySelector('.sq-vol-val');
    const show = () => { rng.value = Math.round(squawk.vol * 100); val.textContent = rng.value + '%'; };
    rng.addEventListener('input', () => { squawk.vol = rng.value / 100; val.textContent = rng.value + '%'; lsSet(LS_VOL, String(squawk.vol)); });
    rng.addEventListener('change', () => { if (canSpeak()) { window.speechSynthesis.cancel(); speak('Volume'); } });
    nav.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      show();
      pop.hidden = false;
      const r = nav.getBoundingClientRect();
      pop.style.top = (r.bottom + 6) + 'px';
      pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left + r.width / 2 - pop.offsetWidth / 2)) + 'px';
    });
    document.addEventListener('pointerdown', (ev) => { if (!pop.hidden && !pop.contains(ev.target)) pop.hidden = true; });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') pop.hidden = true; });
  }

  function initSquawkNav() {
    const nav = document.getElementById('squawkToggle');
    if (nav) { nav.addEventListener('click', () => setSquawk(!squawk.on, true)); initVolume(nav); }
    if (canSpeak()) window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    if (lsGet(LS_SQUAWK) === '1') setSquawk(true, false);
    else syncSquawkUi();
  }

  /* ---------------- Nouveau : ce qui est nouveau depuis ta dernière visite ---------------- */
  // Un bouton par source (n'apparaît que s'il y a du nouveau). Pour chaque source on retient, dans ce navigateur,
  // la date de la dernière annonce lue dès qu'on déroule le bouton. Quand on revient dans l'onglet Nouveau (ou après
  // plus de 2 minutes d'absence), ce qui a été lu a disparu : seules les annonces plus récentes sont affichées.
  // Arriver dans Nouveau puis partir sans rien dérouler ne marque rien comme lu.
  // Les posts de Trump restent affichés directement.
  const SECTIONS = [
    { key: 'fj', label: 'FinancialJuice' },
    { key: 'il', label: 'Investing Live' },
    { key: 'investing', label: 'Investing.com' },
    { key: 'bloomberg', label: 'Bloomberg' },
    { key: 'reuters', label: 'Reuters' },
    { key: 'nyt', label: 'New York Times' },
    { key: 'yahoo', label: 'Yahoo Finance' },
    { key: 'cnbc', label: 'CNBC' },
    { key: 'wsj', label: 'Wall Street Journal' },
    { key: 'ft', label: 'Financial Times' },
    { key: 'bank', label: 'Banques · FX Daily' },
  ];
  const PRESS = { investing: 'Investing.com', bloomberg: 'Bloomberg', reuters: 'Reuters', nyt: 'New York Times', yahoo: 'Yahoo Finance', cnbc: 'CNBC', wsj: 'Wall Street Journal', ft: 'Financial Times' };
  const LS_SEEN = 'fxt-nx-seen';
  const openSections = new Set();
  let showAll = false;
  let maxAtByKey = {};
  const readSeen = () => { try { return JSON.parse(lsGet(LS_SEEN) || '{}') || {}; } catch (e) { return {}; } };
  let baseline = readSeen();   // « dernière visite » : figé pendant la visite pour que la liste ne disparaisse pas sous les yeux
  let hiddenAt = 0;
  let owRendered = false;
  let owLeft = false;
  const isOwOpen = () => { const p = document.getElementById('tab-overwatch'); return !!p && !p.hidden; };
  function leaveOverwatch() { markOwSeen(); owLeft = true; }

  // Overwatch : ce qui a été vu (Trump affiché, boutons de sources déroulés) disparaît à la visite suivante
  const LS_OW_SEEN = 'fxt-ow-seen';
  const readOwSeen = () => { try { return JSON.parse(lsGet(LS_OW_SEEN) || '{}') || {}; } catch (e) { return {}; } };
  let owBase = readOwSeen();   // figé pendant la visite : la liste ne bouge pas sous les yeux
  let owShowAll = false;
  let owMax = {};
  function markOwSeen() {
    if (!owRendered) return;
    const seen = readOwSeen();
    let dirty = false;
    ['trump', ...SECTIONS.filter((x) => openSections.has(x.key)).map((x) => x.key)].forEach((k) => {
      const m = owMax[k];
      // une news arrivée après 22 h n'est pas comptée comme vue le soir : elle reste « nouvelle » le lendemain matin
      const cut22 = new Date(); cut22.setHours(22, 0, 0, 0);
      const v = m && Date.parse(m) > cut22.getTime() ? new Date(cut22.getTime() - 1000).toISOString() : m;
      if (v && (!seen[k] || v > seen[k])) { seen[k] = v; dirty = true; }
    });
    if (dirty) lsSet(LS_OW_SEEN, JSON.stringify(seen));
  }
  function owNewVisit() { owBase = readOwSeen(); owShowAll = false; signatures.ow = null; }

  function markSeen(key) {
    const m = maxAtByKey[key];
    if (!m) return;
    const seen = readSeen();
    if (!seen[key] || m > seen[key]) { seen[key] = m; lsSet(LS_SEEN, JSON.stringify(seen)); }
  }

  function wireHome(box) {
    box.addEventListener('click', (event) => {
        if (event.target.closest('[data-ow-all]')) { owShowAll = !owShowAll; signatures.ow = null; loadHome(owFilter()); return; }
        if (event.target.closest('[data-nx-all]')) { showAll = !showAll; signatures.home = null; loadHome(); return; }
        const sec = event.target.closest('[data-nx-sec]');
        if (sec) {
          const key = sec.dataset.nxSec;
          const body = box.querySelector(`[data-nx-body="${key}"]`);
          const open = !openSections.has(key);
          if (open) { openSections.add(key); if (box.id === 'newsExtras') markSeen(key); } else openSections.delete(key);
          sec.setAttribute('aria-expanded', String(open));
          sec.classList.toggle('is-open', open);
          if (body) body.hidden = !open;
          return;
        }
        const btn = event.target.closest('[data-nx-toggle]');
        if (!btn) return;
        const body = btn.closest('.nx-item').querySelector('.nx-more');
        const open = body.hidden;
        body.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        btn.textContent = open ? 'Masquer' : 'Lire';
      });
  }

  function ensureHome() {
    let box = document.getElementById('newsExtras');
    if (!box) {
      const anchor = document.getElementById('newsCalendar');
      if (!anchor) return null;
      box = document.createElement('div');
      box.id = 'newsExtras';
      anchor.parentNode.insertBefore(box, anchor);
      wireHome(box);
    }
    return box;
  }

  // Fenêtre Overwatch : Trump à gauche, boutons des autres sources à droite
  const owHosts = [];
  function mountOverwatchNews(host) {
    if (!host || owHosts.includes(host)) return;
    owHosts.push(host);
    wireHome(host);
    host.innerHTML = '<p class="speeches-empty">Chargement…</p>';
    loadHome(owFilter());
  }
  // Overwatch : depuis hier 22 h (ce qui est tombé le soir est « remis » le lendemain matin) jusqu'à ce soir minuit
  function owFilter() {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    const start = new Date(d.getTime()); start.setDate(start.getDate() - 1); start.setHours(22, 0, 0, 0);
    const end = new Date(d.getTime()); end.setDate(end.getDate() + 1);
    return { startMs: start.getTime(), endMs: end.getTime(), currencies: null, label: 'Depuis hier 22 h' };
  }
  function renderOverwatch(lists) {
    owRendered = true;
    const keys = [...SECTIONS.map((x) => x.key), 'trump'];
    const shown = {}; let hidden = 0;
    keys.forEach((k) => {
      owMax[k] = lists[k].reduce((m, i) => (i.at > m ? i.at : m), '');
      const base = owBase[k];
      // Trump : TOUS ses posts de la journée restent affichés (même déjà vus) ; seules les autres sources sont filtrées par « nouveau »
      shown[k] = k === 'trump' || owShowAll || !base ? lists[k] : lists[k].filter((i) => i.at > base);
      hidden += lists[k].length - shown[k].length;
    });
    const allBtn = (hidden > 0 || owShowAll)
      ? `<button type="button" class="speech-btn nx-all ow-seen-btn" data-ow-all aria-expanded="${owShowAll}"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${owShowAll ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'}"/></svg>${owShowAll ? 'Masquer les news déjà vues' : `Afficher les news déjà vues (${hidden})`}</button>`
      : '';
    owHosts.forEach((host) => {
      if (!host.isConnected) return;
      const btns = SECTIONS.filter((s) => shown[s.key].length).map((s) => {
        const open = openSections.has(s.key);
        return `<button type="button" class="nx-sec-btn${open ? ' is-open' : ''}" data-nx-sec="${s.key}" aria-expanded="${open}">${esc(s.label)}<span class="nx-count">${shown[s.key].length}</span></button>`;
      }).join('');
      const bodies = SECTIONS.filter((s) => shown[s.key].length).map((s) =>
        `<div class="nx-list" data-nx-body="${s.key}"${openSections.has(s.key) ? '' : ' hidden'}>${shown[s.key].map(homeItem).join('')}</div>`).join('');
      host.innerHTML = `
        <div class="ow-news-col ow-news-left">
          <div class="speeches-toolbar"><span class="speeches-toolbar-title">Trump</span></div>
          <div class="nx-list">${shown.trump.length ? shown.trump.map(homeItem).join('') : `<p class="speeches-empty">${lists.trump.length ? 'Rien de nouveau.' : 'Rien aujourd\'hui.'}</p>`}</div>
        </div>
        <div class="ow-news-col ow-news-right">
          <div class="speeches-toolbar"><span class="speeches-toolbar-title">News</span>${allBtn}</div>
          ${btns ? `<div class="nx-sec-bar">${btns}</div>${bodies}` : `<p class="speeches-empty">${hidden ? 'Rien de nouveau.' : 'Rien aujourd\'hui.'}</p>`}
        </div>`;
      trFill(host);
    });
  }
  function homeItem(it) {
    const url = safeUrl(it.url);
    const link = url ? `<a class="nx-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(it.linkLabel)}</a>` : '';
    const see = it.nid ? `<button type="button" class="speech-btn nx-btn nx-see" data-see="${esc(it.nid)}" data-src="${esc(it.src || '')}" data-feed="${esc(it.feed || '')}" data-at="${esc(it.at)}" data-ttl="${esc(it.title)}" data-href="${esc(url || '')}">Voir la news</button>` : '';
    const more = it.more ? `<button type="button" class="speech-btn nx-btn" data-nx-toggle aria-expanded="false">Lire</button>` : '';
    return `
    <div class="nx-item nx-item--${esc(it.kind)}">
      <span class="nx-time">${esc(fmtTime(it.at))}</span>
      <div class="nx-body">
        ${it.tag ? `<span class="nf-tag${it.kind === 'fj' ? ' nf-tag--red' : ''}">${esc(it.tag)}</span>` : ''}
        <span class="nx-title"${it.needTr ? ' data-need-tr="1"' : ''}>${esc(it.title)}</span>
        <div class="nx-actions">${see}${more}${link}</div>
        ${it.more ? `<div class="nx-more" hidden>${it.more}</div>` : ''}
      </div>
    </div>`;
  }

  async function loadHome(filter) {
    if (filter) homeFilter = filter;
    await guarded('home', async () => {
      const box = ensureHome();
      const c = await client();
      const f = homeFilter;
      if (!c || !f) return;
      if (!box && !owHosts.length) return;
      const startIso = new Date(f.startMs).toISOString();
      const endIso = new Date(f.endMs).toISOString();
      const news = (source) => c.from('news_items').select('id,feed,title,title_fr,url,published_at').eq('source', source).eq('top', true).gte('published_at', startIso).lt('published_at', endIso).order('published_at', { ascending: false }).limit(150);
      const [fj, il, inv, bbg, reu, nyt, yah, cnb, wsj, ftt, ing, trump] = await Promise.all([
        news('fj'), news('investinglive'), news('investing'), news('bloomberg'), news('reuters'), news('nyt'), news('yahoo'), news('cnbc'), news('wsj'), news('ft'),
        c.from('bank_research').select('id,bank,title,title_fr,url,published_at,summary,analyzed_at').gte('published_at', startIso).lt('published_at', endIso).order('published_at', { ascending: false }).limit(10),
        // tous les posts de Trump de la période, quelle que soit la devise filtrée
        c.from('trump_posts').select('id,posted_at,text_en,text_fr,title_fr,stars,url').gte('posted_at', startIso).lt('posted_at', endIso).order('posted_at', { ascending: false }).limit(500),
      ]);
      const lists = { fj: [], il: [], investing: [], bloomberg: [], reuters: [], nyt: [], yahoo: [], cnbc: [], wsj: [], ft: [], bank: [], trump: [] };
      (fj.data || []).forEach((r) => lists.fj.push({ kind: 'fj', tag: '', at: r.published_at, title: r.title_fr || r.title, needTr: !r.title_fr, url: r.url, linkLabel: 'Source' }));
      (il.data || []).forEach((r) => lists.il.push({ kind: 'il', tag: r.feed || '', at: r.published_at, title: r.title_fr || r.title, needTr: !r.title_fr, url: r.url, linkLabel: 'Voir le site', nid: r.id, src: 'investingLive', feed: r.feed }));
      [['investing', inv], ['bloomberg', bbg], ['reuters', reu], ['nyt', nyt], ['yahoo', yah], ['cnbc', cnb], ['wsj', wsj], ['ft', ftt]].forEach(([k, res]) => {
        (res.data || []).forEach((r) => lists[k].push({ kind: 'press', tag: r.feed || PRESS[k], at: r.published_at, title: r.title_fr || r.title, needTr: !r.title_fr, url: r.url, linkLabel: 'Voir le site', nid: r.id, src: PRESS[k], feed: r.feed }));
      });
      (ing.data || []).forEach((r) => lists.bank.push({
        kind: 'ing', tag: 'ING · FX Daily', at: r.published_at, title: (r.analyzed_at && r.title_fr) || r.title, url: r.url, linkLabel: 'Article original',
        more: r.analyzed_at && Array.isArray(r.summary) && r.summary.length ? `<ul class="br-bullets">${r.summary.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '',
      }));
      (trump.data || []).forEach((r) => lists.trump.push({
        kind: 'trump', tag: 'Trump', at: r.posted_at, title: r.title_fr || (r.text_fr || r.text_en || '').slice(0, 140), url: r.url, linkLabel: 'Post original',
        more: paragraphs(r.text_fr || r.text_en),
      }));

      // plus récente annonce de chaque source ; si la section est déroulée, elle compte comme vue
      SECTIONS.forEach((s) => { maxAtByKey[s.key] = lists[s.key].reduce((m, i) => (i.at > m ? i.at : m), ''); if (openSections.has(s.key)) markSeen(s.key); });
      // seulement le nouveau par rapport à la dernière visite
      const shown = {};
      let hiddenCount = 0;
      SECTIONS.forEach((s) => {
        const base = baseline[s.key];
        shown[s.key] = showAll || !base ? lists[s.key] : lists[s.key].filter((i) => i.at > base);
        hiddenCount += lists[s.key].length - shown[s.key].length;
      });

      const owSig = owHosts.length ? SECTIONS.map((s) => lists[s.key].length + (maxAtByKey[s.key] || '')).join('|') + lists.trump.map((i) => i.at).join(',') + [...openSections].join(',') + '|' + owShowAll + JSON.stringify(owBase) : '';
      if (owHosts.length && changed('ow', owSig + startIso)) renderOverwatch(lists);
      const sig = SECTIONS.map((s) => shown[s.key].map((i) => i.at + i.title).join('|')).join('#') + '|' + lists.trump.map((i) => i.at + i.title).join('|') + '@' + startIso + endIso + showAll;
      if (!box || !changed('home', sig)) return;
      const visible = SECTIONS.filter((s) => shown[s.key].length);
      const buttons = visible.map((s) => {
        const open = openSections.has(s.key);
        return `<button type="button" class="nx-sec-btn${open ? ' is-open' : ''}" data-nx-sec="${s.key}" aria-expanded="${open}">${esc(s.label)}<span class="nx-count">${shown[s.key].length}</span></button>`;
      }).join('');
      const bodies = visible.map((s) =>
        `<div class="nx-list" data-nx-body="${s.key}"${openSections.has(s.key) ? '' : ' hidden'}>${shown[s.key].map(homeItem).join('')}</div>`).join('');
      const nothing = !lists.trump.length && !buttons;
      const allBtn = (hiddenCount > 0 || showAll) ? `<button type="button" class="speech-btn nx-all" data-nx-all>${showAll ? 'Seulement le nouveau' : `Tout afficher (+${hiddenCount} déjà vues)`}</button>` : '';
      box.innerHTML = `
        <div class="speeches-toolbar">
          <span class="speeches-toolbar-title">Nouveautés</span>
          <span class="speeches-toolbar-info">${esc(f.label || '')}${showAll ? '' : ' · depuis ta dernière visite'}</span>
          ${allBtn}
        </div>
        ${lists.trump.length ? `<div class="nx-list">${lists.trump.map(homeItem).join('')}</div>` : ''}
        ${buttons ? `<div class="nx-sec-bar">${buttons}</div>${bodies}` : ''}
        ${nothing ? `<p class="speeches-empty">${showAll ? 'Rien sur cette période.' : 'Rien de nouveau depuis ta dernière visite.'}</p>` : ''}`;
      trFill(box);
    });
  }

  /* ---------------- Navigation + rafraîchissement ---------------- */
  function refresh(tabId) {
    if (tabId === FEED_WINDOW) { ensureFeedLayout(); loadFeed(); }
    else if (tabId === BANK_WINDOW) loadBank();
    else if (tabId === SQUAWK_WINDOW) { buildSquawk(); loadSquawkHistory(); }
    else if (tabId === 'tab-overwatch') { if (!isVisible('tab-overwatch') || owLeft) { owNewVisit(); owLeft = false; } loadHome(owFilter()); }
    else if (tabId === HOME_WINDOW) {
      // on (re)vient dans Nouveau : ce qui a été lu (bouton déroulé) la fois d'avant a disparu, seul le nouveau reste
      baseline = readSeen();
      showAll = false;
      openSections.clear();
      signatures.home = null;
      loadHome();
    }
  }

  window.NewsWindows = { refresh, renderHome: loadHome, mountOverwatchNews, leaveOverwatch };

  document.addEventListener('DOMContentLoaded', () => {
    ensureFeedLayout();
    buildSquawk();
    ensureHome();
    initSquawkNav();
    // retour dans l'appli après une absence : la « dernière visite » est mise à jour
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); if (isOwOpen()) markOwSeen(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 2 * 60 * 1000) { baseline = readSeen(); showAll = false; signatures.home = null; if (isVisible(HOME_WINDOW)) loadHome(); if (isOwOpen()) { owNewVisit(); loadHome(owFilter()); } }
    });
    if (window.Auth) window.Auth.onAuthStateChange((s) => { if (s) { loadFeed(); loadBank(); loadHome(); } });
    setInterval(() => {
      if (isVisible(FEED_WINDOW)) loadFeed();
      if (isVisible(SQUAWK_WINDOW)) loadSquawkHistory();
      if (isVisible(BANK_WINDOW)) loadBank();
      if (isVisible(HOME_WINDOW)) loadHome();
      else if (isVisible('tab-overwatch')) loadHome(owFilter());
    }, POLL_MS);
  });
})();
