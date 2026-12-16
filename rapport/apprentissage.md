# Apprentissage du tri des photos (16/12/2026)

- Photos analysées : 291 refusées par Romane, 2500 autres (échantillon).
- Qualité du modèle (AUC, validation croisée) : 0.911
- Seuil choisi pour écarter 75% des photos refusées : 0.592
- À ce seuil, part des autres photos aussi écartées : 10.5%

| Règle | Refus écartés | Autres écartées |
|---|---|---|
| CLIP « hors sujet » ≥ 0.995 | 22.3% | 5.2% |
| Couleurs < 9 (noir et blanc) | 8.6% | 0.4% |
| Netteté < 25 (floue) | 0.0% | 0.0% |
| Beauté < 4.552 | 25.4% | 3.0% |

Beauté moyenne : refus 4.88, autres 5.25

Planches : rapport/autres-ecartees.jpg, rapport/autres-gardees.jpg, rapport/refus-rates.jpg
