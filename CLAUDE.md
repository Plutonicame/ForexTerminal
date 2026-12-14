# Règles de mise en page à respecter (Forex Terminal)

## Attentes de taux (rates.js / style.css) — TRÈS IMPORTANT
- Quand le graphique en courbes (historique des attentes de taux) et le graphique en barres verticales (5 issues) sont côte à côte, ils font **toujours la même hauteur** (fonction `chartH()` partagée, pas d'espace en trop en dessous).
- Le graphique en barres prend **toujours un tiers** de la largeur ; la courbe prend le reste (deux tiers). Tout le reste s'adapte automatiquement.
- Sur petit écran (≤ 900 px : vertical / téléphone) le graphique en barres passe **sous** la courbe, en pleine largeur.
