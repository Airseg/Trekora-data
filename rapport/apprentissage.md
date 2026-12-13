# Apprentissage du tri des photos (13/12/2026)

- Photos analysées : 182 refusées par Romane, 2483 autres (échantillon).
- Qualité du modèle (AUC, validation croisée) : 0.943
- Seuil choisi pour écarter 90% des photos refusées : 0.399
- À ce seuil, part des autres photos aussi écartées : 13.3%

| Règle | Refus écartés | Autres écartées |
|---|---|---|
| CLIP « hors sujet » ≥ 0,6 | 70.3% | 7.5% |
| Couleurs < 9 (noir et blanc) | 5.5% | 0.2% |
| Netteté < 25 (floue) | 0.0% | 0.0% |
| Beauté < 4,7 | 42.3% | 2.1% |

Beauté moyenne : refus 4.78, autres 5.27

Planches : rapport/autres-ecartees.jpg, rapport/autres-gardees.jpg, rapport/refus-rates.jpg
