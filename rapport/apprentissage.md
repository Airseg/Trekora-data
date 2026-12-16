# Apprentissage du tri des photos (16/12/2026)

- Photos analysées : 291 refusées par Romane, 2500 autres (échantillon).
- Qualité du modèle (AUC, validation croisée) : 0.911
- Seuil choisi pour écarter 90% des photos refusées : 0.349
- À ce seuil, part des autres photos aussi écartées : 21.7%

| Règle | Refus écartés | Autres écartées |
|---|---|---|
| CLIP « hors sujet » ≥ 0,6 | 71.8% | 16.8% |
| Couleurs < 9 (noir et blanc) | 8.6% | 0.4% |
| Netteté < 25 (floue) | 0.0% | 0.0% |
| Beauté < 4,7 | 34.7% | 5.5% |

Beauté moyenne : refus 4.88, autres 5.25

Planches : rapport/autres-ecartees.jpg, rapport/autres-gardees.jpg, rapport/refus-rates.jpg
