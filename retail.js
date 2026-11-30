'use strict';

/**
 * retail.js — cartes « COT Retail » (intraday) dans la zone « COT · Positionnement » de chaque devise de la fenêtre « COT ».
 *
 * Données : table Supabase "retail_sentiment", remplie par le bot "retail-bot" à partir de Myfxbook + FXSSI (par paire : la lecture la plus récente, ou la moyenne si même moment)
 * (communauté de traders particuliers : lots, positions, prix moyens d'entrée) et de cours gratuits
 * sans compte (Yahoo Finance). Les paires sont agrégées par devise.
 *   - Carte « COT Retail » : camembert acheteurs / vendeurs de la devise, volumes, et position moyenne
 *     des acheteurs / vendeurs (en gain ou en perte) comparée au cours actuel.
 *   - Carte « COT Retail inversé » : l'INVERSE du retail (les traders particuliers perdent le plus souvent).
 *     C'est une déduction, pas le positionnement réel des institutionnels (non publié en intraday).
 * Couleurs : style.css (variables --intra-*) ou Paramètres > Analyse.
 */
(function () {
  const REFRESH_MS = 60 * 1000;
  // Les lectures ne tournent que lorsque l'onglet « Analyse par devise » est affiché (économise des requêtes).
  const analyseActive = () => { const t = document.getElementById('tab-cot'); return !t || !t.hidden; };

  let rows = {};
  let loaded = false;
  let failed = false;
  let loading = false;

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const pct = (v) => (Number.isFinite(v)
    ? v.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %'
    : '—');
  const SRC = { myfxbook: 'Myfxbook', fxssi: 'FXSSI' };
  const SRC_PRICE = { yahoo: 'Yahoo Finance', stooq: 'Stooq', 'bce-quotidien': 'BCE (quotidien)', direct: 'direct' };
  const int = (n) => Number.isFinite(n) ? Math.round(n).toLocaleString('fr-FR') : '—';
  const px = (v, pair) => (Number.isFinite(v) ? v.toLocaleString('fr-FR', { minimumFractionDigits: pair.endsWith('JPY') ? 3 : 4, maximumFractionDigits: pair.endsWith('JPY') ? 3 : 5 }) : '—');
  function pipsHtml(v) {
    if (!Number.isFinite(v)) return '';
    const n = Math.abs(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
    return `<span class="intra-pnl ${v < 0 ? 'intra-pnl--loss' : 'intra-pnl--gain'}">${v < 0 ? '−' : '+'}${n} pips</span>`;
  }

  function ageText(ms) {
    if (!Number.isFinite(ms)) return '';
    const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (min < 1) return 'à l\'instant';
    if (min < 60) return `il y a ${min} min`;
    const h = Math.floor(min / 60);
    return h < 24 ? `il y a ${h} h ${String(min % 60).padStart(2, '0')}` : `il y a ${Math.floor(h / 24)} j`;
  }

  // Zone « COT · Positionnement » partagée avec retail.js : un bandeau, la carte institutionnelle (cot.js),
  // puis les cartes retail (retail.js). Chaque script n'écrit que dans son propre emplacement.
  function ensureCotShell(panel) {
    let section = panel.querySelector('.cot');
    if (!section) {
      section = document.createElement('div');
      section.className = 'cot';
      section.innerHTML = '<div class="cot-head"></div><div class="cot-institutional"></div><div class="cot-retail"></div>';
      panel.appendChild(section);
    }
    return section;
  }

  function pieSvg(long, short, cls, ariaLabel) {
    const total = long + short;
    const R = 86, C = 100;
    if (!(total > 0)) return '<div class="intra-pie-empty">—</div>';
    let angle = -Math.PI / 2;
    let out = '';
    [{ key: 'long', v: long, name: 'Long' }, { key: 'short', v: short, name: 'Short' }].forEach((s) => {
      if (!(s.v > 0)) return;
      const share = s.v / total;
      const a0 = angle;
      const a1 = angle + share * 2 * Math.PI;
      angle = a1;
      const tip = `${s.name} : ${pct(share * 100)}`;
      if (share >= 0.9999) {
        out += `<circle class="intra-slice intra-slice--${cls}-${s.key}" cx="${C}" cy="${C}" r="${R}"><title>${esc(tip)}</title></circle>`;
      } else {
        const x0 = C + R * Math.cos(a0), y0 = C + R * Math.sin(a0);
        const x1 = C + R * Math.cos(a1), y1 = C + R * Math.sin(a1);
        out += `<path class="intra-slice intra-slice--${cls}-${s.key}" d="M${C} ${C} L${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${share > 0.5 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z"><title>${esc(tip)}</title></path>`;
      }
      if (share >= 0.06) {
        const mid = (a0 + a1) / 2;
        out += `<text class="intra-slice-label" x="${(C + R * 0.6 * Math.cos(mid)).toFixed(1)}" y="${(C + R * 0.6 * Math.sin(mid) + 4).toFixed(1)}" text-anchor="middle">${pct(share * 100)}</text>`;
      }
    });
    return `<svg class="intra-pie" viewBox="0 0 200 200" role="img" aria-label="${esc(ariaLabel)}">${out}</svg>`;
  }

  const row = (labelHtml, valueHtml, extra) =>
    `<div class="intra-row${extra ? ' ' + extra : ''}"><span class="intra-row-label">${labelHtml}</span><span class="intra-row-value">${valueHtml}</span></div>`;

  function retailBias(l) {
    if (l >= 52) return `Retail majoritairement acheteur (${pct(l)} long)`;
    if (l <= 48) return `Retail majoritairement vendeur (${pct(100 - l)} short)`;
    return 'Retail équilibré';
  }

  function contraSignal(retailLong) {
    const strong = retailLong >= 70 || retailLong <= 30;
    if (retailLong >= 60) return `Biais contrarien baissier${strong ? ' (fort)' : ''} : le retail est très acheteur`;
    if (retailLong <= 40) return `Biais contrarien haussier${strong ? ' (fort)' : ''} : le retail est très vendeur`;
    return 'Pas de biais contrarien net : le retail est partagé';
  }

  function sideLine(side, label) {
    if (!side || !(side.pairs_total > 0)) return row(label, 'cours indisponible pour le moment');
    const lossShare = Number.isFinite(side.loss_lots_pct) ? ` (${pct(side.loss_lots_pct)} des lots)` : '';
    const state = side.pairs_in_loss === 0 ? 'gain' : (side.pairs_in_loss === side.pairs_total ? 'perte' : 'mixte');
    const txt = side.pairs_in_loss === 0
      ? `en gain sur les ${int(side.pairs_total)} paires`
      : `en perte sur <b class="intra-pnl--${state === 'perte' ? 'loss' : 'mixed'}">${int(side.pairs_in_loss)} paire${side.pairs_in_loss > 1 ? 's' : ''} sur ${int(side.pairs_total)}</b>${lossShare}`;
    return row(label, txt);
  }

  function cards(r, infoHtml) {
    const L = Number(r.long_pct);
    const S = Number(r.short_pct);
    const d = r.details || {};
    const pairs = Array.isArray(r.pairs) ? r.pairs : [];
    const ccy = r.currency;
    const lots = d.lots || null;
    const pos = d.positions || null;
    const posLong = Number.isFinite(Number(d.long_pct_positions)) ? Number(d.long_pct_positions) : NaN;
    const b = d.buyers || null;
    const sl = d.sellers || null;

    // Source(s) retenue(s) pour la paire : la plus récente, ou la moyenne des deux si elles datent du même moment
    const pairSrcTxt = (p) => {
      const list = Array.isArray(p.src) ? p.src : [];
      if (!list.length) return '';
      const names = list.map((x) => SRC[x] || x);
      return list.length > 1 ? ` · moyenne ${esc(names.join(' + '))}` : ` · ${esc(names[0])}`;
    };

    const pairList = pairs.map((p) => {
      const lotsTxt = Number.isFinite(p.lots_long) && Number.isFinite(p.lots_short) ? ` · ${int(p.lots_long + p.lots_short)} lots` : '';
      const priceTxt = Number.isFinite(p.price)
        ? `Cours ${px(p.price, p.pair)}`
          + (Number.isFinite(p.buyers_entry) ? ` · acheteurs ${esc(ccy)} : entrée moy. ${px(p.buyers_entry, p.pair)} ${pipsHtml(p.buyers_pips)}` : '')
          + (Number.isFinite(p.sellers_entry) ? ` · vendeurs ${esc(ccy)} : entrée moy. ${px(p.sellers_entry, p.pair)} ${pipsHtml(p.sellers_pips)}` : '')
        : 'Cours indisponible';
      return `
      <li class="intra-pair">
        <span class="intra-pair-name">${esc(p.pair)}</span>
        <span class="intra-pair-val">${pct(Number(p.long_pct))} long · ${pct(Number(p.short_pct))} short${lotsTxt}${pairSrcTxt(p)}</span>
        <span class="intra-pair-px">${priceTxt}</span>
      </li>`;
    }).join('');

    const subParts = [
      `Traders particuliers (${(Array.isArray(r.sources) && r.sources.length ? r.sources.map((x) => SRC[x] || x).join(' + ') : 'Myfxbook')}, lecture la plus récente)`,
      `intraday · moyenne sur ${esc(r.n_pairs)} paire${r.n_pairs > 1 ? 's' : ''}`,
    ];
    if (b && b.pairs_total > 0 && sl && sl.pairs_total > 0) {
      subParts.push(`positions moyennes en perte : acheteurs ${int(b.pairs_in_loss)}/${int(b.pairs_total)} paires, vendeurs ${int(sl.pairs_in_loss)}/${int(sl.pairs_total)}`);
    }

    const retail = `
      <div class="intra-card">
        <div class="intra-card-head">
          <h3 class="intra-card-title">COT Retail · majorité perdante</h3>
          <span class="intra-card-sub">${subParts.join(' · ')}</span>
        </div>
        <div class="intra-body">
          <div class="intra-pie-wrap intra-pie-wrap--click" data-hist="retail" data-ccy="${esc(r.currency)}" role="button" tabindex="0" title="Voir les 30 derniers jours">${pieSvg(L, S, 'retail', 'COT Retail : acheteurs et vendeurs')}</div>
          <div class="intra-details">
            ${row('<i class="intra-dot intra-dot--retail-long"></i>Long (acheteurs)', `<b>${pct(L)}</b> des lots${Number.isFinite(posLong) ? ` · ${pct(posLong)} des positions` : ''}`)}
            ${row('<i class="intra-dot intra-dot--retail-short"></i>Short (vendeurs)', `<b>${pct(S)}</b> des lots${Number.isFinite(posLong) ? ` · ${pct(100 - posLong)} des positions` : ''}`)}
            ${lots ? row('Volume', `${int(lots.long)} lots acheteurs · ${int(lots.short)} lots vendeurs`, 'intra-row--sep') : ''}
            ${pos ? row('Positions ouvertes', `${int(pos.long)} acheteuses · ${int(pos.short)} vendeuses`) : ''}
            ${sideLine(b, 'Acheteurs : position moyenne')}
            ${sideLine(sl, 'Vendeurs : position moyenne')}
            <p class="intra-bias">${esc(retailBias(L))}</p>
            <p class="intra-note">Pour chaque paire, on garde la lecture la plus récente entre Myfxbook et FXSSI (Oanda, Dukascopy, FXBlue...) ; si elles datent du même moment (30 min d'écart max), c'est la moyenne des deux. Volumes, positions et position moyenne viennent de Myfxbook (prix moyen d'entrée de tous les acheteurs ou vendeurs, comparé au cours actuel) : ils sont absents d'une paire quand FXSSI est la seule lecture retenue. Ce n'est pas un pourcentage de traders : Myfxbook ne publie pas la part de traders perdants.</p>
            <details class="intra-pairs">
              <summary>Voir les ${pairs.length} paire${pairs.length > 1 ? 's' : ''} prises en compte</summary>
              <ul class="intra-pair-list">${pairList}</ul>
            </details>
            <p class="intra-note">${infoHtml}</p>
          </div>
        </div>
      </div>`;

    const contra = `
      <div class="intra-card">
        <div class="intra-card-head">
          <h3 class="intra-card-title">COT Retail inversé</h3>
          <span class="intra-card-sub">Inverse du COT Retail ci-dessus (déduction, pas une mesure)</span>
        </div>
        <div class="intra-body">
          <div class="intra-pie-wrap intra-pie-wrap--click" data-hist="contra" data-ccy="${esc(r.currency)}" role="button" tabindex="0" title="Voir les 30 derniers jours">${pieSvg(S, L, 'contra', 'COT Retail inversé')}</div>
          <div class="intra-details">
            ${row('<i class="intra-dot intra-dot--contra-long"></i>Lecture haussière', `<b>${pct(S)}</b>`)}
            ${row('<i class="intra-dot intra-dot--contra-short"></i>Lecture baissière', `<b>${pct(L)}</b>`)}
            <p class="intra-bias">${esc(contraSignal(L))}</p>
            <p class="intra-note">Les traders particuliers perdent le plus souvent (les avertissements obligatoires des brokers l'indiquent) : cette carte retourne simplement leur positionnement. Ce n'est pas le positionnement réel des institutionnels, qui n'est pas publié en intraday ; pour les institutionnels, voir le COT hebdomadaire.</p>
          </div>
        </div>
      </div>`;
    return retail + contra;
  }

  function renderPanel(panel) {
    const code = panel.dataset.currency;
    const slot = ensureCotShell(panel).querySelector('.cot-retail');
    const r = rows[code];
    const anyRow = Object.keys(rows).length > 0;

    const empty = (msg) => {
      const sig = `empty:${msg}`;
      if (slot.dataset.sig === sig) return;
      slot.dataset.sig = sig;
      slot.innerHTML = `<p class="intra-empty">COT Retail : ${esc(msg)}</p>`;
    };

    if (!loaded) return empty(failed ? 'impossible de charger le positionnement retail pour le moment.' : 'chargement…');
    if (!r) {
      return empty(anyRow
        ? 'pas de lecture récente pour cette devise (aucune paire disponible).'
        : 'aucune source connectée pour le moment. Ajoute tes accès Myfxbook dans Supabase (Edge Functions > Secrets) pour l\'activer.');
    }

    const asOfMs = Date.parse(r.as_of);
    const stale = Number.isFinite(asOfMs) && Date.now() - asOfMs > 60 * 60 * 1000;
    const sources = (Array.isArray(r.sources) ? r.sources : []).map((x) => SRC[x] || x).join(' + ');
    const pxSources = ((r.details && r.details.price_sources) || []).map((x) => SRC_PRICE[x] || x).join(' + ');
    const info = [
      `Source : ${esc(sources)}${pxSources ? ` · cours : ${esc(pxSources)}` : ''}`,
      `<span class="intra-age" data-asof="${Number.isFinite(asOfMs) ? asOfMs : ''}">lecture ${esc(ageText(asOfMs))}</span>`,
      stale ? '⚠ lecture ancienne (marché fermé ?)' : '',
    ].filter(Boolean).join(' · ');

    const sig = `${r.updated_at}|${r.as_of}|${stale ? 'stale' : 'ok'}`; // « lecture ancienne » fait partie de la signature
    if (slot.dataset.sig === sig) return;
    slot.dataset.sig = sig;
    slot.innerHTML = cards(r, info);
  }

  function renderAll() {
    document.querySelectorAll('.currency-panel[data-win="cot"]').forEach(renderPanel);
  }

  // Les « il y a X min » se mettent à jour toutes les 30 s sans relire la base.
  function refreshAges() {
    document.querySelectorAll('.intra-age[data-asof]').forEach((el) => {
      const ms = Number(el.dataset.asof);
      if (Number.isFinite(ms)) el.textContent = `lecture ${ageText(ms)}`;
    });
  }

  async function load() {
    if (loading) return;
    const client = window.Auth && window.Auth.getClient ? window.Auth.getClient() : null;
    if (!client) return;
    loading = true;
    try {
      const { data, error } = await client.from('retail_sentiment').select('*');
      if (error) throw error;
      rows = {};
      (data || []).forEach((r) => { rows[r.currency] = r; });
      loaded = true;
      failed = false;
    } catch (err) {
      console.error('[FX-RETAIL] Lecture impossible :', err);
      if (!loaded) failed = true;
    } finally {
      loading = false;
      renderAll();
    }
  }

  /* ---------- Pop-up : 30 derniers jours (table retail_history, une photo par jour, Paris) ---------- */
  const parisDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }); // AAAA-MM-JJ
  const shortDay = (iso) => { const [, m, d] = iso.split('-'); return d + '/' + m; };

  function closeHist() { const o = document.querySelector('.intra-hist-ov'); if (o) o.remove(); }

  /* Durée d'une bougie du COT Retail : « Jour » (30 jours) ou « Semaine » (52 semaines) — choix mémorisé, commun aux pop-ups et à la page Devise */
  const LS_TF = 'fxt-retail-hist-tf';
  const getTf = () => { try { return localStorage.getItem(LS_TF) === 'W' ? 'W' : 'D'; } catch (e) { return 'D'; } };
  const setTf = (v) => { try { localStorage.setItem(LS_TF, v); } catch (e) { /* ignoré */ } };
  const tfTitle = (tf) => (tf === 'W' ? '52 dernières semaines' : '30 derniers jours');
  const tfButtons = (tf) => `<span class="intra-hist-tf" role="group" aria-label="Durée d'une bougie"><button type="button" data-tf="D" class="${tf === 'D' ? 'is-active' : ''}" aria-pressed="${tf === 'D'}" title="Une bougie = un jour (30 jours)">Jour</button><button type="button" data-tf="W" class="${tf === 'W' ? 'is-active' : ''}" aria-pressed="${tf === 'W'}" title="Une bougie = une semaine (52 semaines)">Semaine</button></span>`;

  async function openHist(ccy, kind) {
    closeHist();
    const contra = kind === 'contra';
    const name = contra ? 'COT Retail inversé' : 'COT Retail';
    const ov = document.createElement('div');
    ov.className = 'intra-hist-ov';
    ov.innerHTML = `<div class="intra-hist-card" role="dialog" aria-label="Historique ${name}">
      <div class="intra-hist-head"><span class="intra-hist-title">${esc(ccy)} · ${name} · <span data-hist-span>${tfTitle(getTf())}</span></span>${tfButtons(getTf())}<button type="button" class="intra-hist-close" aria-label="Fermer">✕</button></div>
      <div class="intra-hist-legend"><span><i class="intra-dot intra-dot--${contra ? 'contra-long' : 'retail-long'}"></i>${contra ? 'Lecture haussière (en haut)' : 'Acheteurs (en haut)'}</span><span><i class="intra-dot intra-dot--${contra ? 'contra-short' : 'retail-short'}"></i>${contra ? 'Lecture baissière (en bas)' : 'Vendeurs (en bas)'}</span></div>
      <div class="intra-hist-chart"><p class="intra-hist-msg">Chargement…</p></div>
      <p class="intra-hist-foot"></p></div>`;
    document.body.appendChild(ov);
    const draw = () => {
      ov.querySelector('[data-hist-span]').textContent = tfTitle(getTf());
      ov.querySelectorAll('[data-tf]').forEach((b) => { const on = b.dataset.tf === getTf(); b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on)); });
      histInto(ov.querySelector('.intra-hist-chart'), ov.querySelector('.intra-hist-foot'), ccy, contra);
    };
    ov.addEventListener('click', (e) => {
      if (e.target === ov || e.target.closest('.intra-hist-close')) { closeHist(); return; }
      const t = e.target.closest('[data-tf]'); if (t) { setTf(t.dataset.tf); draw(); }
    });
    draw();
  }

  // Pop-up du COT institutionnel (clic sur son camembert dans la fenêtre COT)
  function openInstHist(ccy) {
    closeHist();
    const ov = document.createElement('div');
    ov.className = 'intra-hist-ov';
    ov.innerHTML = `<div class="intra-hist-card" role="dialog" aria-label="Historique COT Institutionnels">
      <div class="intra-hist-head"><span class="intra-hist-title">${esc(ccy)} · COT Institutionnels · 52 dernières semaines</span><button type="button" class="intra-hist-close" aria-label="Fermer">✕</button></div>
      <div class="intra-hist-legend"><span><i class="intra-dot intra-dot--inst-long"></i>Long (en haut)</span><span><i class="intra-dot intra-dot--inst-short"></i>Short (en bas)</span></div>
      <div class="intra-hist-chart"></div><p class="intra-hist-foot"></p></div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('.intra-hist-close')) closeHist(); });
    instInto(ov.querySelector('.intra-hist-chart'), ov.querySelector('.intra-hist-foot'), ccy);
  }

  const mondayOf = (iso) => { const d = new Date(iso + 'T12:00:00Z'); const k = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - k); return d.toISOString().slice(0, 10); };

  // Dessine l'historique (jour : 30 jours · semaine : 52 semaines, dernière lecture de chaque semaine) dans chart/foot
  async function histInto(chart, foot, ccy, contra) {
    const tf = getTf();
    const client = window.Auth && window.Auth.getClient ? window.Auth.getClient() : null;
    try {
      if (!client) throw new Error('non connecté');
      const { data, error } = await client.from('retail_history').select('day,long_pct,short_pct').eq('currency', ccy).order('day', { ascending: false }).limit(tf === 'W' ? 380 : 30);
      if (error) throw error;
      const by = {};
      (data || []).forEach((x) => { by[x.day] = x; });
      const slots = []; // { key, label, row }
      if (tf === 'W') {
        const lastOf = {};
        Object.keys(by).sort().forEach((d) => { lastOf[mondayOf(d)] = by[d]; }); // la plus récente de chaque semaine l'emporte
        let mon = mondayOf(parisDay(Date.now()));
        const list = [];
        for (let i = 0; i < 52; i++) { list.unshift(mon); const d = new Date(mon + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 7); mon = d.toISOString().slice(0, 10); }
        list.forEach((m) => slots.push({ key: m, label: 'sem. du ' + shortDay(m), row: lastOf[m] }));
      } else {
        for (let i = 29; i >= 0; i--) { const d = parisDay(Date.now() - i * 86400000); slots.push({ key: d, label: shortDay(d), row: by[d] }); }
      }
      let have = 0;
      const cols = slots.map((sl) => {
        const x = sl.row;
        if (!x) return `<div class="intra-hist-col intra-hist-col--none" title="${sl.label} : pas de donnée"></div>`;
        have += 1;
        const L = Number(x.long_pct), S = Number(x.short_pct), t = (L + S) || 1;
        const top = (contra ? S : L) / t * 100, bot = 100 - top;
        const lt = contra ? 'Lecture haussière' : 'Acheteurs', st = contra ? 'Lecture baissière' : 'Vendeurs';
        return `<div class="intra-hist-col" title="${sl.label} : ${lt} ${top.toFixed(1).replace('.', ',')} % · ${st} ${bot.toFixed(1).replace('.', ',')} %"><div class="intra-hist-top intra-hist-top--${contra ? 'contra' : 'retail'}" style="height:${top.toFixed(2)}%"></div><div class="intra-hist-bot intra-hist-bot--${contra ? 'contra' : 'retail'}" style="height:${bot.toFixed(2)}%"></div></div>`;
      }).join('');
      chart.innerHTML = `<div class="intra-hist-axis"><span>100 %</span><span>50 %</span><span>0 %</span></div><div class="intra-hist-cols">${cols}<i class="intra-hist-mid"></i></div>`;
      const unit = tf === 'W' ? 'semaine' : 'jour';
      foot.textContent = `${slots[0].label} → ${slots[slots.length - 1].label}` + (have < slots.length ? ` · ${have} ${unit}${have > 1 ? 's' : ''} enregistré${have > 1 ? 's' : ''} (l'historique se constitue jour après jour, une valeur par jour : la dernière lecture du jour)` : '');
    } catch (e) {
      chart.innerHTML = `<p class="intra-hist-msg">Historique indisponible (${esc(e && e.message || e)}).</p>`;
    }
  }

  // Historique hebdomadaire des institutionnels (données du robot COT)
  function instInto(chart, foot, ccy) {
    const h = window.Cot && window.Cot.instHistory ? window.Cot.instHistory(ccy) : null;
    if (!h) { chart.innerHTML = '<p class="intra-hist-msg">Pas de données COT institutionnelles pour cette devise.</p>'; foot.textContent = ''; return; }
    const list = h.list.slice(-52);
    const dayFmt = (d) => { const p = String(d).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0].slice(2) : d; };
    const cols = list.map((x) => {
      const t = (x.l + x.s) || 1; const top = x.l / t * 100; const bot = 100 - top;
      return `<div class="intra-hist-col" title="${dayFmt(x.d)} : Long ${top.toFixed(1).replace('.', ',')} % · Short ${bot.toFixed(1).replace('.', ',')} %"><div class="intra-hist-top intra-hist-top--inst" style="height:${top.toFixed(2)}%"></div><div class="intra-hist-bot intra-hist-bot--inst" style="height:${bot.toFixed(2)}%"></div></div>`;
    }).join('');
    chart.innerHTML = `<div class="intra-hist-axis"><span>100 %</span><span>50 %</span><span>0 %</span></div><div class="intra-hist-cols">${cols}<i class="intra-hist-mid"></i></div>`;
    foot.textContent = `${dayFmt(list[0].d)} → ${dayFmt(list[list.length - 1].d)} · ${list.length} semaine${list.length > 1 ? 's' : ''}` + (h.full ? '' : ' (l\'historique complet arrive avec la prochaine mise à jour du robot COT)');
  }

  // Page d'une devise : historiques affichés d'office, sans clic — COT retail (30 jours) et COT institutionnel (hebdomadaire)
  function mountHist(host, ccy) {
    if (!host) return null;
    const card = (title, legend, key) => `<div class="intra-hist-card intra-hist-card--inline" data-hist="${key}">
      <div class="intra-hist-head"><span class="intra-hist-title">${esc(ccy)} · ${title}</span>${key === 'retail' ? tfButtons(getTf()) : ''}</div>
      <div class="intra-hist-legend">${legend}</div>
      <div class="intra-hist-chart"><p class="intra-hist-msg">Chargement…</p></div><p class="intra-hist-foot"></p></div>`;
    host.innerHTML = card('COT Retail · <span data-hist-span>' + tfTitle(getTf()) + '</span>', '<span><i class="intra-dot intra-dot--retail-long"></i>Acheteurs (en haut)</span><span><i class="intra-dot intra-dot--retail-short"></i>Vendeurs (en bas)</span>', 'retail')
      + card('COT Institutionnels · 52 dernières semaines', '<span><i class="intra-dot intra-dot--inst-long"></i>Long (en haut)</span><span><i class="intra-dot intra-dot--inst-short"></i>Short (en bas)</span>', 'inst');
    const q = (k) => { const el = host.querySelector(`[data-hist="${k}"]`); return [el.querySelector('.intra-hist-chart'), el.querySelector('.intra-hist-foot')]; };
    const draw = () => {
      host.querySelectorAll('[data-hist-span]').forEach((e) => { e.textContent = tfTitle(getTf()); });
      host.querySelectorAll('[data-tf]').forEach((b) => { const on = b.dataset.tf === getTf(); b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on)); });
      histInto(...q('retail'), ccy, false); instInto(...q('inst'), ccy);
    };
    host.addEventListener('click', (e) => { const t = e.target.closest('[data-tf]'); if (t) { setTf(t.dataset.tf); draw(); } });
    draw();
    const onCot = () => { if (host.isConnected) draw(); else document.removeEventListener('fx-cot-loaded', onCot); };
    document.addEventListener('fx-cot-loaded', onCot);
    return { reload: draw };
  }

  document.addEventListener('click', (e) => {
    const w = e.target.closest('.intra-pie-wrap--click');
    if (w) openHist(w.dataset.ccy, w.dataset.hist);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeHist();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('intra-pie-wrap--click')) { e.preventDefault(); openHist(e.target.dataset.ccy, e.target.dataset.hist); }
  });

  document.addEventListener('DOMContentLoaded', () => {
    renderAll();
    if (window.Auth) window.Auth.onAuthStateChange((session) => { if (session) load(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && analyseActive()) load(); });
    setInterval(() => { if (!document.hidden && analyseActive()) load(); }, REFRESH_MS);
    setInterval(refreshAges, 30 * 1000);
  });

  window.Retail = { reload: load, mountHist, openInstHist };
})();
