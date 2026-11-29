'use strict';

/**
 * globe.js
 * Fenêtre « Globe » : globe 3D plein écran (CesiumJS), vue depuis l'espace, avec les navires de transport en direct.
 *
 *  - Rendu « Google Earth » : Photorealistic 3D Tiles de Google (même donnée que Google Earth) si une clé
 *    Google Maps Platform est renseignée (GOOGLE_MAPS_API_KEY dans supabase-config.js). Sans clé, ou si Google
 *    refuse la clé, le globe passe sur l'imagerie satellite gratuite d'Esri.
 *  - Navires : pétroliers et cargos / porte-conteneurs (AIS, via l'edge function ais-bot qui alimente la table
 *    ships). Lecture en un seul appel (fonction SQL get_ships), rafraîchie toutes les 2 minutes tant que la
 *    fenêtre est ouverte. Les points de passage stratégiques (Ormuz, Suez, Malacca...) affichent le nombre de
 *    navires présents et un bouton pour y voler.
 *  - Le globe n'est créé qu'à la première ouverture de la fenêtre ; il est mis en pause quand on la quitte.
 * Couleurs : style.css (variables --globe-*) ou Paramètres > Thème > Globe.
 */
(function () {
  const PANEL_ID = 'tab-globe';
  const CESIUM_VERSION = '1.119.0';
  const CESIUM_BASE = `https://cdn.jsdelivr.net/npm/cesium@${CESIUM_VERSION}/Build/Cesium/`;
  const ESRI_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  // Frontières terrestres de tous les pays (Natural Earth, domaine public) : un 2e lien de secours si le CDN est indisponible
  const BORDERS_URLS = [
    'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_admin_0_boundary_lines_land.geojson',
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_boundary_lines_land.geojson',
  ];
  const SHIPS_POLL_MS = 2 * 60 * 1000;
  const SPACE_VIEW = { lon: 35, lat: 22, h: 24000000 };
  const LS_FILTERS = 'fxt-globe-filters';

  // Points de passage qui comptent pour les marchés : [nom, ouest, sud, est, nord, pourquoi]
  const CHOKES = [
    ['Ormuz', 54.0, 24.3, 58.8, 27.3, 'Pétrole du Golfe : environ un cinquième de la consommation mondiale'],
    ['Bab-el-Mandeb', 41.5, 11.5, 45.5, 14.5, 'Entrée de la mer Rouge : route Asie-Europe via Suez'],
    ['Suez', 31.8, 29.3, 33.3, 31.6, 'Canal Asie-Europe : pétrole, GNL, conteneurs'],
    ['Malacca', 98.0, 1.0, 104.5, 6.0, 'Route Asie : pétrole vers la Chine, le Japon, la Corée'],
    ['Taïwan', 118.0, 22.0, 121.8, 26.5, 'Conteneurs et pétrole d\'Asie de l\'Est'],
    ['Panama', -80.4, 8.6, -79.2, 9.6, 'Canal Atlantique-Pacifique : GNL, céréales, conteneurs'],
    ['Gibraltar', -6.3, 35.7, -4.8, 36.4, 'Entrée de la Méditerranée'],
    ['Bosphore', 28.8, 40.9, 29.3, 41.3, 'Pétrole de la mer Noire et de la Caspienne'],
    ['Manche', -2.5, 49.8, 2.0, 51.6, 'Nord de l\'Europe : conteneurs de Rotterdam, Anvers, Le Havre'],
    ['Golfe du Mexique', -98.0, 26.0, -88.0, 30.5, 'Exportations de pétrole et de GNL des États-Unis'],
    ['Cap de Bonne-Espérance', 16.0, -37.0, 21.0, -33.0, 'Déroutement des navires évitant la mer Rouge'],
  ];

  const CATS = {
    tanker: { label: 'Pétroliers', cssVar: '--globe-tanker', fallback: '#ff8a1f', one: 'Pétrolier' },
    cargo: { label: 'Cargos / porte-conteneurs', cssVar: '--globe-cargo', fallback: '#4d94ff', one: 'Cargo / porte-conteneurs' },
  };

  let built = false;
  let active = false;
  let viewer = null;
  let initPromise = null;
  let googleOn = false;
  let timer = null;
  let loadingShips = false;
  let shipsAt = 0;
  let shipRows = [];
  let selected = null;
  const collections = {};
  const filters = { tanker: true, cargo: true };
  const els = {};

  try {
    const f = JSON.parse(localStorage.getItem(LS_FILTERS) || 'null');
    if (f && typeof f === 'object') { filters.tanker = f.tanker !== false; filters.cargo = f.cargo !== false; }
  } catch (e) { /* stockage indisponible */ }

  const cssVar = (n, d) => { try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d; } catch (e) { return d; } };
  const nf = new Intl.NumberFormat('fr-FR');

  /* ---------------- Chargement de CesiumJS (à la demande) ---------------- */
  function loadCesium() {
    if (window.Cesium) return Promise.resolve();
    if (loadCesium.p) return loadCesium.p;
    window.CESIUM_BASE_URL = CESIUM_BASE;
    loadCesium.p = new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = CESIUM_BASE + 'Widgets/widgets.css';
      document.head.appendChild(css);
      const s = document.createElement('script');
      s.src = CESIUM_BASE + 'Cesium.js';
      s.async = true;
      s.onload = () => (window.Cesium ? resolve() : reject(new Error('Cesium absent')));
      s.onerror = () => { loadCesium.p = null; reject(new Error('Impossible de charger CesiumJS')); };
      document.head.appendChild(s);
    });
    return loadCesium.p;
  }

  /* ---------------- Page ---------------- */
  function setStatus(text) {
    if (!els.status) return;
    els.status.textContent = text || '';
    els.status.hidden = !text;
  }

  function build() {
    if (built) return;
    const sec = document.getElementById(PANEL_ID);
    if (!sec) return;
    built = true;
    sec.innerHTML = `
      <div class="calendar-toolbar"><span class="calendar-toolbar-title">Globe</span>
        <div class="calendar-toolbar-tools globe-bar" data-globe-bar></div>
      </div>
      <div class="globe-choke" data-globe-choke aria-label="Points de passage stratégiques"></div>
      <div class="globe-wrap">
        <div class="globe-view" data-globe-view></div>
        <div class="globe-status" data-globe-status>Chargement du globe…</div>
        <div class="globe-info" data-globe-info hidden></div>
      </div>`;
    els.sec = sec;
    els.bar = sec.querySelector('[data-globe-bar]');
    els.choke = sec.querySelector('[data-globe-choke]');
    els.view = sec.querySelector('[data-globe-view]');
    els.status = sec.querySelector('[data-globe-status]');
    els.info = sec.querySelector('[data-globe-info]');

    els.bar.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-cat]');
      if (b) {
        filters[b.dataset.cat] = !filters[b.dataset.cat];
        try { localStorage.setItem(LS_FILTERS, JSON.stringify(filters)); } catch (e) { /* ignoré */ }
        applyFilters();
        renderBar();
        return;
      }
      if (ev.target.closest('[data-globe-home]') && viewer) flyHome();
    });
    els.choke.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-choke]');
      if (b && viewer) flyToChoke(Number(b.dataset.choke));
    });
    renderBar();
    renderChokes();
  }

  function counts() {
    const c = { tanker: 0, cargo: 0 };
    shipRows.forEach((r) => { if (c[r[5]] !== undefined) c[r[5]] += 1; });
    return c;
  }

  function renderBar() {
    if (!els.bar) return;
    const c = counts();
    els.bar.innerHTML = Object.keys(CATS).map((k) => `<button type="button" class="globe-chip${filters[k] ? '' : ' is-off'}" data-cat="${k}" aria-pressed="${filters[k]}" style="--c:${cssVar(CATS[k].cssVar, CATS[k].fallback)}"><span class="globe-dot"></span>${CATS[k].label}<b>${shipRows.length ? nf.format(c[k]) : ''}</b></button>`).join('')
      + '<button type="button" class="globe-chip" data-globe-home>Vue globe</button>';
  }

  function chokeCounts() {
    return CHOKES.map((q) => {
      let n = 0;
      for (const r of shipRows) { if (r[2] >= q[1] && r[2] <= q[3] && r[1] >= q[2] && r[1] <= q[4]) n += 1; }
      return n;
    });
  }

  function renderChokes() {
    if (!els.choke) return;
    const n = chokeCounts();
    els.choke.innerHTML = CHOKES.map((q, i) => `<button type="button" class="globe-chip" data-choke="${i}" title="${String(q[5]).replace(/"/g, '&quot;')}">${q[0]}${shipRows.length ? `<b>${nf.format(n[i])}</b>` : ''}</button>`).join('');
  }

  /* ---------------- Fond de l'espace (réglage Paramètres > Thème > Globe) ---------------- */
  const GALAXY_URL = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r150/examples/textures/cube/MilkyWay/dark-s_';
  function spaceMode() {
    const m = getComputedStyle(document.documentElement).getPropertyValue('--globe-space').trim().replace(/['"]/g, '');
    return m === 'black' || m === 'galaxy' ? m : 'stars';
  }
  function applySpace(v) {
    const C = window.Cesium;
    if (!v || !C) return;
    const sc = v.scene;
    if (!v._defSky) v._defSky = sc.skyBox;
    const mode = spaceMode();
    if (v._spaceMode === mode) return;
    v._spaceMode = mode;
    sc.backgroundColor = C.Color.BLACK;
    if (mode === 'black') {
      sc.skyBox.show = false; sc.sun.show = false; sc.moon.show = false;
      return;
    }
    sc.sun.show = true; sc.moon.show = true;
    if (mode === 'stars') { sc.skyBox = v._defSky; sc.skyBox.show = true; return; }
    // galaxie : panorama de la Voie lactée ; si le téléchargement échoue, on garde les étoiles
    if (!v._galaxy) {
      const u = (k) => GALAXY_URL + k + '.jpg';
      try {
        v._galaxy = new C.SkyBox({ sources: { positiveX: u('px'), negativeX: u('nx'), positiveY: u('py'), negativeY: u('ny'), positiveZ: u('pz'), negativeZ: u('nz') } });
      } catch (e) { v._galaxy = null; }
    }
    if (v._galaxy) { sc.skyBox = v._galaxy; sc.skyBox.show = true; } else { v._spaceMode = null; }
  }

  /* ---------------- Frontières des pays (traits fins, couleur --globe-borders) ---------------- */
  // Le fichier n'est téléchargé qu'une fois, même si le globe et le mini-globe d'Overwatch l'utilisent tous les deux.
  function loadBorders() {
    if (loadBorders.p) return loadBorders.p;
    loadBorders.p = (async () => {
      for (const url of BORDERS_URLS) {
        try {
          const r = await fetch(url);
          if (!r.ok) continue;
          const j = await r.json();
          if (j && Array.isArray(j.features) && j.features.length) return j;
        } catch (e) { /* on essaie le lien suivant */ }
      }
      loadBorders.p = null; // pas de réponse : on pourra réessayer à la prochaine ouverture
      return null;
    })();
    return loadBorders.p;
  }

  /* ---------------- Clic sur un pays = page de sa devise ---------------- */
  const COUNTRIES_URLS = [
    // 50 m : mêmes tracés que les frontières affichées, pour que la teinte au survol colle aux traits
    'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_50m_admin_0_countries.geojson',
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson',
    'https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_110m_admin_0_countries.geojson',
  ];
  // pays -> devise (codes ISO à 2 et 3 lettres, selon ce que contient le fichier) ; zone euro à jour de 2026 (Bulgarie incluse)
  const CCY_OF = {};
  [
    ['USD', 'US USA'], ['CAD', 'CA CAN'], ['CHF', 'CH CHE LI LIE'], ['AUD', 'AU AUS'], ['NZD', 'NZ NZL'], ['JPY', 'JP JPN'], ['GBP', 'GB GBR'],
    ['EUR', 'AT AUT BE BEL BG BGR CY CYP DE DEU EE EST ES ESP FI FIN FR FRA GR GRC HR HRV IE IRL IT ITA LT LTU LU LUX LV LVA MT MLT NL NLD PT PRT SI SVN SK SVK AD AND MC MCO SM SMR VA VAT ME MNE XK XKX KOS'],
  ].forEach(([c, list]) => list.split(' ').forEach((k) => { CCY_OF[k] = c; }));

  function loadCountries() {
    if (loadCountries.p) return loadCountries.p;
    loadCountries.p = (async () => {
      for (const url of COUNTRIES_URLS) {
        try {
          const r = await fetch(url);
          if (!r.ok) continue;
          const j = await r.json();
          if (j && Array.isArray(j.features) && j.features.length) {
            // On ne garde que les pays des 8 devises, avec leur boîte englobante pour un test rapide
            return j.features.map((f) => {
              const p = f.properties || {};
              let ccy = null;
              for (const k of [p.ISO_A2_EH, p.ISO_A2, p.ADM0_A3, p.ISO_A3_EH, p.ISO_A3, p.SOV_A3]) if (k && CCY_OF[k]) { ccy = CCY_OF[k]; break; }
              if (!ccy || !f.geometry) return null;
              const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
              return { ccy, polys: polys.map((rings) => { let x0 = 180, x1 = -180, y0 = 90, y1 = -90; rings[0].forEach(([x, y]) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }); return { rings, x0, x1, y0, y1 }; }) };
            }).filter(Boolean);
          }
        } catch (e) { /* lien suivant */ }
      }
      loadCountries.p = null;
      return null;
    })();
    return loadCountries.p;
  }

  function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  let countriesCache = null;
  function findCcy(list, lon, lat) {
    for (const c of list) {
      for (const p of c.polys) {
        if (lon < p.x0 || lon > p.x1 || lat < p.y0 || lat > p.y1) continue;
        if (inRing(lon, lat, p.rings[0]) && !p.rings.slice(1).some((h) => inRing(lon, lat, h))) return c.ccy;
      }
    }
    return null;
  }
  async function currencyAt(lon, lat) {
    const list = await loadCountries();
    if (!list) return null;
    countriesCache = list;
    return findCcy(list, lon, lat);
  }

  // Survol : le pays (et tous ceux de la même devise, ex. la zone euro) s'assombrit légèrement, à l'intérieur de ses frontières
  function setupHover(v) {
    const C = window.Cesium;
    const tint = {}; // devise -> entités (créées à la 1re fois, puis seulement montrées / cachées)
    let curCcy = null; let down = false; let raf = 0; let lastPos = null;
    function show(ccy) {
      if (ccy === curCcy) return;
      if (curCcy && tint[curCcy]) tint[curCcy].forEach((e) => { e.show = false; });
      curCcy = ccy;
      v.canvas.style.cursor = ccy ? 'pointer' : '';
      if (!ccy) return;
      if (!tint[ccy]) {
        tint[ccy] = [];
        (countriesCache || []).filter((c) => c.ccy === ccy).forEach((c) => c.polys.forEach((p) => {
          const flat = (ring) => C.Cartesian3.fromDegreesArray(ring.reduce((a, q) => { a.push(q[0], q[1]); return a; }, []));
          const holes = p.rings.slice(1).map((h) => new C.PolygonHierarchy(flat(h)));
          tint[ccy].push(v.entities.add({ polygon: { hierarchy: new C.PolygonHierarchy(flat(p.rings[0]), holes), material: C.Color.BLACK.withAlpha(0.32), classificationType: C.ClassificationType.BOTH } }));
        }));
      }
      tint[ccy].forEach((e) => { e.show = true; });
    }
    function update() {
      raf = 0;
      if (!lastPos || down || !countriesCache) return;
      const cart = v.camera.pickEllipsoid(lastPos, v.scene.globe.ellipsoid);
      if (!cart) { show(null); return; }
      const g = C.Cartographic.fromCartesian(cart);
      show(findCcy(countriesCache, C.Math.toDegrees(g.longitude), C.Math.toDegrees(g.latitude)));
    }
    const h = new C.ScreenSpaceEventHandler(v.scene.canvas);
    h.setInputAction((m) => { lastPos = m.endPosition; if (!raf) raf = requestAnimationFrame(update); }, C.ScreenSpaceEventType.MOUSE_MOVE);
    h.setInputAction(() => { down = true; show(null); }, C.ScreenSpaceEventType.LEFT_DOWN);
    h.setInputAction(() => { down = false; }, C.ScreenSpaceEventType.LEFT_UP);
    v.canvas.addEventListener('mouseleave', () => show(null));
    loadCountries().then((l) => { if (l) countriesCache = l; }); // chargé d'avance pour que le survol réponde tout de suite
  }

  async function openCountryAt(v, pos) {
    const C = window.Cesium;
    const cart = v.camera.pickEllipsoid(pos, v.scene.globe.ellipsoid);
    if (!cart) return; // clic dans le ciel
    const g = C.Cartographic.fromCartesian(cart);
    const ccy = await currencyAt(C.Math.toDegrees(g.longitude), C.Math.toDegrees(g.latitude));
    if (!ccy) return;
    const btn = document.querySelector('.menu-tab[data-tab="tab-devise"]');
    if (btn) btn.click();
    setTimeout(() => document.dispatchEvent(new CustomEvent('fx-devise-open', { detail: { code: ccy, from: 'tab-globe' } })), 0);
  }

  function styleBorders(v) {
    const C = window.Cesium;
    if (!v || !C || !v._borders) return;
    const col = C.Color.fromCssColorString(cssVar('--globe-borders', '#2a2a2a')) || C.Color.GRAY;
    const mat = new C.ColorMaterialProperty(col);
    v._borders.entities.values.forEach((e) => {
      if (!e.polyline) return;
      e.polyline.material = mat;
      e.polyline.depthFailMaterial = undefined; // surtout pas : les frontières de l'autre côté de la Terre apparaîtraient à travers le globe
      e.polyline.width = 1;
    });
  }

  async function addBorders(v) {
    const C = window.Cesium;
    if (!v || !C || v._borders || v._bordersLoading) return;
    v._bordersLoading = true;
    try {
      const json = await loadBorders();
      if (!json || v.isDestroyed()) return;
      const ds = await C.GeoJsonDataSource.load(json, { clampToGround: false, stroke: C.Color.GRAY, strokeWidth: 1 });
      if (v.isDestroyed()) return;
      v._borders = ds;
      await v.dataSources.add(ds);
      styleBorders(v);
    } catch (e) {
      console.warn('globe.js frontières', e);
    } finally {
      v._bordersLoading = false;
    }
  }

  /* ---------------- Globe ---------------- */
  function flyHome() {
    const C = window.Cesium;
    viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(SPACE_VIEW.lon, SPACE_VIEW.lat, SPACE_VIEW.h), duration: 2.5 });
  }

  function flyToChoke(i) {
    const q = CHOKES[i];
    if (!q) return;
    const C = window.Cesium;
    const pad = 0.6;
    viewer.camera.flyTo({ destination: C.Rectangle.fromDegrees(q[1] - pad, q[2] - pad, q[3] + pad, q[4] + pad), duration: 2.5 });
  }

  async function initViewer() {
    if (viewer) return;
    if (initPromise) return initPromise;
    initPromise = (async () => {
      await loadCesium();
      const C = window.Cesium;
      const v = new C.Viewer(els.view, {
        baseLayer: false,
        baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
        animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, vrButton: false,
        skyAtmosphere: new C.SkyAtmosphere(),
      });
      v.scene.globe.enableLighting = false;
      v.scene.screenSpaceCameraController.minimumZoomDistance = 30;
      v.scene.globe.showGroundAtmosphere = true;
      // fond : satellite gratuit (aussi utilisé tant que Google 3D charge, ou en secours)
      v.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({ url: ESRI_URL, maximumLevel: 18, credit: 'Imagerie : Esri, Maxar, Earthstar Geographics' }));
      v.camera.setView({ destination: C.Cartesian3.fromDegrees(SPACE_VIEW.lon, SPACE_VIEW.lat, SPACE_VIEW.h) });
      viewer = v;
      applySpace(v);
      addBorders(v); // sans attendre : le globe s'affiche tout de suite, les frontières arrivent ensuite

      Object.keys(CATS).forEach((k) => {
        collections[k] = v.scene.primitives.add(new C.PointPrimitiveCollection());
      });

      // points de passage : étiquettes
      CHOKES.forEach((q) => {
        v.entities.add({
          position: C.Cartesian3.fromDegrees((q[1] + q[3]) / 2, (q[2] + q[4]) / 2, 0),
          label: {
            text: q[0], font: '12px "Space Mono", monospace', fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 3,
            style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -16),
            distanceDisplayCondition: new C.DistanceDisplayCondition(4e4, 9e6),
          },
        });
      });

      // clic sur un navire
      const handler = new C.ScreenSpaceEventHandler(v.scene.canvas);
      handler.setInputAction((m) => {
        const p = v.scene.pick(m.position);
        const ship = p && p.id && p.id.fxShip;
        if (ship) selectShip(p.primitive, ship); else { selectShip(null, null); openCountryAt(v, m.position).catch((e) => console.warn('globe.js pays', e)); }
      }, C.ScreenSpaceEventType.LEFT_CLICK);

      setupHover(v);
      await addGoogleTiles(v);
      applyFilters();
    })().catch((e) => {
      console.warn('globe.js', e);
      initPromise = null;
      setStatus('Impossible de charger le globe : ' + (e && e.message ? e.message : 'erreur inconnue'));
      throw e;
    });
    return initPromise;
  }

  // Google Earth 3D (Photorealistic 3D Tiles) si une clé est renseignée ; sinon, ou en cas de refus, imagerie Esri.
  async function addGoogleTiles(v) {
    const C = window.Cesium;
    const key = (window.APP_CONFIG && window.APP_CONFIG.GOOGLE_MAPS_API_KEY) || '';
    if (!key) { setStatus('Imagerie satellite Esri · pour la vue Google Earth 3D, renseigne GOOGLE_MAPS_API_KEY'); return; }
    try {
      C.GoogleMaps.defaultApiKey = key;
      const ts = await C.createGooglePhotorealistic3DTileset();
      let failed = 0;
      ts.tileFailed.addEventListener(() => {
        failed += 1;
        if (failed === 3 && googleOn) {
          googleOn = false;
          v.scene.primitives.remove(ts);
          v.scene.globe.show = true;
          setStatus('Google Earth 3D indisponible (clé refusée ou API non activée) · imagerie Esri');
        }
      });
      v.scene.primitives.add(ts);
      v.scene.globe.show = false;
      googleOn = true;
      setStatus('');
    } catch (e) {
      console.warn('globe.js google', e);
      googleOn = false;
      v.scene.globe.show = true;
      setStatus('Google Earth 3D indisponible (clé refusée ou API non activée) · imagerie Esri');
    }
  }

  function applyFilters() {
    Object.keys(CATS).forEach((k) => { if (collections[k]) collections[k].show = !!filters[k]; });
  }

  /* ---------------- Navires ---------------- */
  function selectShip(point, r) {
    if (selected && selected.point) {
      try { selected.point.pixelSize = selected.size; selected.point.outlineWidth = 1; } catch (e) { /* point retiré */ }
    }
    selected = null;
    if (!r || !point) { els.info.hidden = true; return; }
    selected = { point, size: point.pixelSize };
    point.pixelSize = point.pixelSize * 2.2;
    point.outlineWidth = 2;

    const cat = CATS[r[5]] || { one: 'Navire' };
    const lines = [
      ['Type', cat.one],
      ['MMSI', String(r[0])],
      ['Vitesse', r[3] == null ? '—' : String(Math.round(r[3] * 10) / 10) + ' nœuds'],
      ['Cap', r[4] == null ? '—' : Math.round(r[4]) + '°'],
      ['Destination', r[7] || '—'],
      ['Longueur', r[8] ? r[8] + ' m' : '—'],
    ];
    els.info.textContent = '';
    const title = document.createElement('b');
    title.textContent = r[6] || 'Navire sans nom';
    els.info.appendChild(title);
    lines.forEach(([k, val]) => { const s = document.createElement('span'); s.textContent = `${k} : ${val}`; els.info.appendChild(s); });
    const a = document.createElement('a');
    a.href = 'https://www.marinetraffic.com/en/ais/details/ships/mmsi:' + encodeURIComponent(String(r[0]));
    a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Fiche du navire (MarineTraffic)';
    a.className = 'trump-tweet-link';
    els.info.appendChild(a);
    els.info.hidden = false;
  }

  function drawShips() {
    if (!viewer) return;
    const C = window.Cesium;
    selectShip(null, null);
    const h = googleOn ? 150 : 5; // un peu au-dessus de la surface : les tuiles 3D de Google ne sont pas sur l'ellipsoïde
    const colors = {};
    Object.keys(CATS).forEach((k) => { colors[k] = C.Color.fromCssColorString(cssVar(CATS[k].cssVar, CATS[k].fallback)); collections[k].removeAll(); });
    const outline = C.Color.BLACK.withAlpha(0.6);
    const scale = new C.NearFarScalar(2e5, 1.7, 2.5e7, 0.7);
    shipRows.forEach((r) => {
      const col = collections[r[5]];
      if (!col) return;
      col.add({ position: C.Cartesian3.fromDegrees(r[2], r[1], h), pixelSize: 4, color: colors[r[5]], outlineColor: outline, outlineWidth: 1, scaleByDistance: scale, id: { fxShip: r } });
    });
  }

  function updateShipStatus() {
    if (!els.status) return;
    if (!shipRows.length) {
      setStatus('Aucun navire pour le moment : le robot AIS n\'a pas encore de données (clé AISStream à renseigner, puis environ 1 h pour remplir la carte)');
      return;
    }
    const t = shipsAt ? new Date(shipsAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
    const base = googleOn ? '' : (window.APP_CONFIG && window.APP_CONFIG.GOOGLE_MAPS_API_KEY ? 'Google Earth 3D indisponible · imagerie Esri · ' : 'Imagerie satellite Esri · ');
    setStatus(`${base}${nf.format(shipRows.length)} navires · mis à jour à ${t}`);
  }

  async function loadShips() {
    if (loadingShips || !viewer) return;
    const client = window.Auth && window.Auth.getClient ? window.Auth.getClient() : null;
    if (!client) return;
    loadingShips = true;
    try {
      if (!(await window.Auth.getSession())) return;
      const { data, error } = await client.rpc('get_ships');
      if (error) throw error;
      shipRows = Array.isArray(data) ? data.filter((r) => Array.isArray(r) && Number.isFinite(r[1]) && Number.isFinite(r[2]) && CATS[r[5]]) : [];
      shipsAt = Date.now();
      drawShips();
      renderBar();
      renderChokes();
      updateShipStatus();
    } catch (e) {
      console.warn('globe.js ships', e);
      if (!shipRows.length) setStatus('Impossible de charger les navires pour le moment');
    } finally {
      loadingShips = false;
    }
  }

  /* ---------------- Ouverture / fermeture de la fenêtre ---------------- */
  function setActive(on) {
    active = !!on;
    if (!active) {
      if (viewer) viewer.useDefaultRenderLoop = false;
      if (timer) { clearInterval(timer); timer = null; }
      return;
    }
    build();
    if (!els.view) return;
    initViewer().then(() => {
      if (!active || !viewer) return;
      viewer.useDefaultRenderLoop = true;
      viewer.resize();
      loadShips();
      if (!timer) timer = setInterval(() => { if (active && !document.hidden) loadShips(); }, SHIPS_POLL_MS);
    }).catch(() => { /* message déjà affiché */ });
  }

  /* Mini-globe (fenêtre Overwatch) : vue globale, sans bouton, déplaçable / zoomable à la souris ou au doigt */
  let mini = null; let miniEl = null; let miniOn = false; let miniInit = null;
  function mountMini(host) {
    if (!host || miniEl === host) return;
    miniEl = host;
    host.classList.add('ow-globe-host');
    const rb = document.createElement('button');
    rb.type = 'button'; rb.className = 'ow-globe-reset'; rb.title = 'Replacer le globe'; rb.setAttribute('aria-label', 'Replacer le globe');
    rb.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
    rb.addEventListener('click', () => {
      if (!mini) return;
      const C = window.Cesium;
      mini.camera.flyTo({ destination: C.Cartesian3.fromDegrees(SPACE_VIEW.lon, SPACE_VIEW.lat, SPACE_VIEW.h), duration: 1.2 });
    });
    host.appendChild(rb);
  }
  function setMiniActive(on) {
    miniOn = !!on;
    if (!miniOn) { if (mini) mini.useDefaultRenderLoop = false; return; }
    if (!miniEl) return;
    if (mini) { mini.useDefaultRenderLoop = true; mini.resize(); return; }
    if (miniInit) return;
    miniInit = loadCesium().then(() => {
      if (!miniEl) return;
      const C = window.Cesium;
      const v = new C.Viewer(miniEl, {
        baseLayer: false,
        baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false,
        animation: false, timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, vrButton: false,
        skyAtmosphere: new C.SkyAtmosphere(),
      });
      v.scene.globe.showGroundAtmosphere = true;
      const ctl = v.scene.screenSpaceCameraController; // zoom progressif (défaut Cesium : 5, trop brusque)
      ctl.zoomFactor = 1.03; ctl.inertiaZoom = 0.05; ctl.minimumZoomDistance = 30;
      v.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({ url: ESRI_URL, maximumLevel: 18, credit: 'Esri' }));
      v.camera.setView({ destination: C.Cartesian3.fromDegrees(SPACE_VIEW.lon, SPACE_VIEW.lat, SPACE_VIEW.h) });
      mini = v;
      applySpace(v);
      addBorders(v);
      v.useDefaultRenderLoop = miniOn;
      v.resize();
    }).catch((e) => { console.warn('globe.js mini', e); miniInit = null; });
  }

  window.Globe = { setActive, reload: loadShips, mountMini, setMiniActive };

  document.addEventListener('DOMContentLoaded', () => {
    window.addEventListener('fx-theme-changed', () => { applySpace(viewer); applySpace(mini); styleBorders(viewer); styleBorders(mini); if (viewer && shipRows.length) drawShips(); renderBar(); });
  });
})();
