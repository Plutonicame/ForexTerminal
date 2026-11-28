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

  function build() {
    if (built) return;
    const sec = document.getElementById(PANEL_ID);
    if (!sec) return;
    built = true;
    sec.innerHTML = `<div class="calendar-toolbar"><span class="calendar-toolbar-title">Devise</span></div>
      <div class="dv-grid" role="list" aria-label="Économies">${DEVISES.map(tile).join('')}</div>`;
    // image introuvable : on la retire, la case garde son dégradé
    sec.querySelectorAll('.dv-img').forEach((img) => img.addEventListener('error', () => img.remove()));
    sec.querySelector('.dv-grid').addEventListener('click', (ev) => {
      const t = ev.target.closest('.dv-tile');
      if (!t) return;
      document.dispatchEvent(new CustomEvent('fx-devise-open', { detail: { code: t.dataset.currency } }));
    });
  }

  build();
  window.Devise = { list: DEVISES.map((d) => ({ code: d.code, name: d.name, country: d.country })) };
})();
