# Apprend le goût de Romane à partir des photos qu'elle a refusées (data/photos-refusees.json, 11 déc.).
# On compare ses refus à un échantillon des autres photos, puis on écrit scripts/modele-refus.json
# (un petit modèle linéaire sur l'empreinte CLIP + beauté, netteté, couleurs) utilisé par tri-images.py.
# Écrit aussi rapport/apprentissage.md et des planches de vignettes (rapport/*.jpg) pour vérifier à l'œil.
# Usage : python scripts/apprendre-tri.py   (variables : NEGATIFS=5000, RAPPEL=0.9)
import glob
import io
import json
import pickle
import os
import random
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tri_commun import Juge, charger, variables, vignette_commons, vignettes_mapillary  # noqa: E402

DOSSIER = os.environ.get("DOSSIER", "data")
ICI = os.path.dirname(os.path.abspath(__file__))
NEG = int(os.environ.get("NEGATIFS", "5000"))
RAPPEL = float(os.environ.get("RAPPEL", "0.9"))
TOKEN = os.environ.get("MAPILLARY_TOKEN", "")
random.seed(11)
FIN = time.time() + float(os.environ.get("APPRENDRE_MAX_MIN", "300")) * 60
CACHE_F = os.environ.get("FEATS", "/tmp/feats/feats.pkl")  # reprise : les photos déjà analysées ne sont pas refaites
feats = pickle.load(open(CACHE_F, "rb")) if os.path.exists(CACHE_F) else {}
print(f"{len(feats)} photos déjà analysées (reprise)")

refus = json.load(open(f"{DOSSIER}/photos-refusees.json", encoding="utf-8"))["photos"]
autres = {}
for f in sorted(glob.glob(f"{DOSSIER}/randos-*.json")):
    for r in json.load(open(f, encoding="utf-8")):
        for ph in [r.get("photo")] + (r.get("galerie") or []):
            if ph and ph.get("url") and not ph.get("pan"):
                autres[vignette_commons(ph["url"])] = 0
        for m in r.get("mapillary") or []:
            autres["mly:" + m["id"]] = 0
urls_refus = {(k if k.startswith("mly:") else vignette_commons(k)) for k in refus}
# Les photos de comparaison déjà analysées (reprise) sont gardées d'abord : sinon l'échantillon change quand les données changent
deja = [k for k, v in feats.items() if v["y"] == 0][:NEG]
autres_libres = sorted(set(autres) - urls_refus - set(deja))
negatifs = deja + random.sample(autres_libres, max(0, min(NEG - len(deja), len(autres_libres))))
items = [(u, 1) for u in sorted(urls_refus)] + [(u, 0) for u in negatifs]
print(f"{len(urls_refus)} refus, {len(negatifs)} autres photos")

ids = [u[4:] for u, _ in items if u.startswith("mly:")]
vm = vignettes_mapillary(ids, TOKEN) if (ids and TOKEN) else {}
items = [((vm.get(u[4:]) if u.startswith("mly:") else u), y, u) for u, y in items]
items = [x for x in items if x[0]]

TRAIN_NOW = os.environ.get("TRAIN_NOW") == "1"  # entraîner tout de suite avec les photos déjà analysées
reste = [] if TRAIN_NOW else sorted([x for x in items if x[2] not in feats], key=lambda x: -x[1])  # les photos refusées d'abord
incomplet = False
if reste:
    juge = Juge()
    debut = time.time()
    os.makedirs(os.path.dirname(CACHE_F), exist_ok=True)
    with ThreadPoolExecutor(6) as pool:
        for i in range(0, len(reste), 32):
            if time.time() > FIN:
                incomplet = True
                print(f"Temps écoulé : {len(reste) - i} photos restent pour le passage suivant")
                break
            lot = reste[i : i + 32]
            images = list(pool.map(lambda x: charger(x[0].replace("/330px-", "/1280px-")), lot))  # taille déjà en cache chez Wikimedia : pas de 429
            ok = [(x, im) for x, im in zip(lot, images) if im is not None]
            if not ok:
                continue
            for (x, im), m in zip(ok, juge.mesurer([im for _, im in ok])):
                im.thumbnail((200, 200))
                tampon = io.BytesIO()
                im.save(tampon, "JPEG", quality=70)
                feats[x[2]] = {"x": variables(m), "y": x[1], "m": {c: m[c] for c in "mqbnc"}, "im": tampon.getvalue()}
            if (i // 32) % 10 == 0:
                print(f"  {i + 32}/{len(reste)} ({int(time.time() - debut)} s)")
                pickle.dump(feats, open(CACHE_F, "wb"))
    pickle.dump(feats, open(CACHE_F, "wb"))
if incomplet:
    if os.environ.get("GITHUB_OUTPUT"):
        open(os.environ["GITHUB_OUTPUT"], "a").write("incomplet=oui\n")
    sys.exit(0)
cles = [x[2] for x in items if x[2] in feats]
X = np.stack([feats[k]["x"] for k in cles])
Y = np.array([feats[k]["y"] for k in cles])
M = [feats[k]["m"] for k in cles]
U = cles
IM = [Image.open(io.BytesIO(feats[k]["im"])).convert("RGB") for k in cles]
print(f"Analysées : {int(Y.sum())} refus, {int((1 - Y).sum())} autres")

from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.metrics import roc_auc_score  # noqa: E402
from sklearn.model_selection import cross_val_predict  # noqa: E402

clf = LogisticRegression(C=0.5, class_weight="balanced", max_iter=3000)
p = cross_val_predict(clf, X, Y, cv=5, method="predict_proba")[:, 1]
auc = roc_auc_score(Y, p)
seuil = float(np.quantile(p[Y == 1], 1 - RAPPEL))
part_autres = float((p[(Y == 0)] >= seuil).mean())
clf.fit(X, Y)

# Règles simples : quelle part des refus et des autres chacune écarte
def part(f, y):
    sel = [f(m) for m, yy in zip(M, Y) if yy == y]
    return sum(sel) / max(1, len(sel))

# Seuils des règles simples : on n'écarte pas plus de 5 % (CLIP) et 3 % (beauté) des photos « normales » :
# les photos libres sont rares, il ne faut pas en perdre de bonnes.
m_autres = np.array([m["m"] for m, y in zip(M, Y) if y == 0])
b_autres = np.array([m["b"] for m, y in zip(M, Y) if y == 0])
regles = {"m": round(float(max(0.6, np.quantile(m_autres, 0.95))), 3), "c": 9.0, "n": 25.0, "b": round(float(min(4.7, np.quantile(b_autres, 0.03))), 3)}
lignes = [
    f"# Apprentissage du tri des photos ({time.strftime('%d/%m/%Y')})",
    "",
    f"- Photos analysées : {int(Y.sum())} refusées par Romane, {int((1 - Y).sum())} autres (échantillon).",
    f"- Qualité du modèle (AUC, validation croisée) : {auc:.3f}",
    f"- Seuil choisi pour écarter {RAPPEL:.0%} des photos refusées : {seuil:.3f}",
    f"- À ce seuil, part des autres photos aussi écartées : {part_autres:.1%}",
    "",
    "| Règle | Refus écartés | Autres écartées |",
    "|---|---|---|",
]
for nom, f in [
    (f"CLIP « hors sujet » ≥ {regles['m']}", lambda m: m["m"] >= regles["m"]),
    ("Couleurs < 9 (noir et blanc)", lambda m: m["c"] < regles["c"]),
    ("Netteté < 25 (floue)", lambda m: m["n"] < regles["n"]),
    (f"Beauté < {regles['b']}", lambda m: m["b"] < regles["b"]),
]:
    lignes.append(f"| {nom} | {part(f, 1):.1%} | {part(f, 0):.1%} |")
lignes += ["", "Beauté moyenne : refus " + f"{np.mean([m['b'] for m, y in zip(M, Y) if y]):.2f}, autres {np.mean([m['b'] for m, y in zip(M, Y) if not y]):.2f}"]

json.dump({
    "_aide": "Modèle appris sur les photos refusées par Romane (apprendre-tri.py). r = probabilité de refus ; écartée si r ≥ seuil.",
    "w": [round(float(v), 5) for v in clf.coef_[0]],
    "b": round(float(clf.intercept_[0]), 5),
    "seuil": round(seuil, 4),
    "regles": regles,
    "auc": round(auc, 4),
}, open(f"{ICI}/modele-refus.json", "w", encoding="utf-8"), ensure_ascii=False)

# Planches de vignettes pour vérifier à l'œil : autres photos que le modèle écarterait / garderait
os.makedirs("rapport", exist_ok=True)
proba = clf.predict_proba(X)[:, 1]


def planche(indices, nom, titre):
    indices = list(indices)[:48]
    if not indices:
        return
    W, H = 8 * 200, 6 * 160 + 30
    pl = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(pl)
    d.text((8, 8), titre, fill="black")
    for n, i in enumerate(indices):
        im = IM[i].copy()
        im.thumbnail((196, 156))
        x, y = (n % 8) * 200, 30 + (n // 8) * 160
        pl.paste(im, (x + 2, y + 2))
        d.text((x + 4, y + 140), f"r={proba[i]:.2f} b={M[i]['b']:.1f}", fill="yellow")
    pl.save(f"rapport/{nom}.jpg", quality=80)


autres_i = [i for i in range(len(Y)) if Y[i] == 0]
random.shuffle(autres_i)
planche([i for i in autres_i if proba[i] >= seuil], "autres-ecartees", "Autres photos que le nouveau tri ECARTE")
planche([i for i in autres_i if proba[i] < seuil and M[i]["b"] >= regles["b"] and M[i]["m"] < regles["m"]], "autres-gardees", "Autres photos que le nouveau tri GARDE")
planche(sorted([i for i in range(len(Y)) if Y[i] == 1 and proba[i] < seuil], key=lambda i: proba[i]), "refus-rates", "Photos refusees par Romane que le modele ne reconnait pas")
lignes += ["", "Planches : rapport/autres-ecartees.jpg, rapport/autres-gardees.jpg, rapport/refus-rates.jpg"]
open("rapport/apprentissage.md", "w", encoding="utf-8").write("\n".join(lignes) + "\n")
print("\n".join(lignes))
