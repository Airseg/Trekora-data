# Tri des photos par ANALYSE D'IMAGE (version 2, 11 déc.), gratuit, sur le processeur de GitHub Actions.
# Chaque photo (principale, galerie Commons/Panoramax, Mapillary) est regardée et écartée si :
#  - Romane l'a refusée à la main (data/photos-refusees.json) ;
#  - le modèle appris sur ses 2 135 refus la juge à refuser (scripts/modele-refus.json, apprendre-tri.py) ;
#  - CLIP y voit surtout ce qu'elle ne veut pas (gens, bâtiments, gros plans, documents, dessins, 360°…) ;
#  - elle est floue, en noir et blanc / sépia, ou pas assez belle (note de beauté LAION).
# Quasi-doublons (même vue prise deux fois, même scène à quelques pas) : seule la plus belle est gardée.
# On garde ensuite les 10 plus belles réparties sur le chemin, et la plus belle devient la photo principale.
# Usage : python scripts/tri-images.py <zone>   (ESSAI=1 : n'écrit rien, affiche seulement les verdicts)
# Les verdicts sont gardés dans data/tri/<zone>.json : une photo déjà jugée n'est plus téléchargée.
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tri_commun import Juge, charger, variables, vignette_commons, vignettes_mapillary  # noqa: E402

ZONE = sys.argv[1]
DOSSIER = os.environ.get("DOSSIER", "data")
FICHIER = f"{DOSSIER}/randos-{ZONE}.json"
CACHE = f"{DOSSIER}/tri/{ZONE}.json"
ESSAI = os.environ.get("ESSAI") == "1"
TOKEN = os.environ.get("MAPILLARY_TOKEN", "")
GALERIE_MAX = int(os.environ.get("GALERIE_GARDER", "10"))
FIN = time.time() + float(os.environ.get("TRI_MAX_MIN", "12" if ESSAI else "75")) * 60
VERSION = 3  # 3 : photos panoramiques écartées
# Deux photos d'une même rando sont des doublons si leurs empreintes CLIP diffèrent de moins de DOUBLON_MAX bits sur 256
# (28 bits ≈ deux images à plus de 94 % semblables pour CLIP : même vue, cadrage à peine décalé).
DOUBLON_MAX = int(os.environ.get("DOUBLON_MAX", "28"))
_PLANS = np.random.RandomState(7).standard_normal((768, 256)).astype(np.float32)
ICI = os.path.dirname(os.path.abspath(__file__))

REFUS = set(json.load(open(f"{DOSSIER}/photos-refusees.json", encoding="utf-8"))["photos"])
MODELE = {}
if os.path.exists(f"{ICI}/modele-refus.json"):
    MODELE = json.load(open(f"{ICI}/modele-refus.json", encoding="utf-8"))
REGLES = {"m": 0.6, "c": 9.0, "n": 25.0, "b": 4.7, **MODELE.get("regles", {})}
W = np.array(MODELE["w"], dtype=np.float32) if MODELE else None


def cle_commons(url):
    import urllib.parse

    nom = urllib.parse.unquote(str(url).split("?")[0].rsplit("/", 1)[-1])
    if nom[:1].isdigit() and "px-" in nom[:8]:
        nom = nom.split("px-", 1)[1]
    return nom.replace(" ", "_")


def cle(ph):
    if ph.get("pan"):
        return "pan:" + ph["pan"]
    return cle_commons(ph["url"])


def empreinte(emb):
    """Empreinte courte (256 bits, 64 caractères) de l'image : deux vues presque identiques ont presque les mêmes bits."""
    bits = (np.asarray(emb, dtype=np.float32) @ _PLANS) > 0
    return np.packbits(bits).tobytes().hex()


def ecart(h1, h2):
    return bin(int(h1, 16) ^ int(h2, 16)).count("1")


def score_modele(x):
    if W is None:
        return 0.0
    z = float(variables(x) @ W + MODELE["b"])
    return 1 / (1 + np.exp(-z))


def verdict(x):
    """Raison du refus, ou "" si la photo est gardée."""
    if x.get("r", 0) >= MODELE.get("seuil", 2):
        return "ressemble aux photos refusées"
    if x.get("a", 1) > 1.9 or x.get("a", 1) < 0.9:
        return "panorama ou format vertical"
    if x["m"] >= REGLES["m"]:
        return x["q"]
    if x["c"] < REGLES["c"]:
        return "noir et blanc"
    if x["n"] < REGLES["n"]:
        return "floue"
    if x["b"] < REGLES["b"]:
        return "pas assez belle"
    return ""


randos = json.load(open(FICHIER, encoding="utf-8"))
cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}
cache = {k: v for k, v in cache.items() if v.get("v") == VERSION and v.get("s") == MODELE.get("seuil")}

a_juger, titres = {}, {}
for r in randos:
    for ph in [r.get("photo")] + (r.get("galerie") or []):
        if ph and ph.get("url"):
            k = cle(ph)
            titres[k] = str(ph.get("page", k)).split("File:")[-1]
            # Photo gardée mais jugée avant l'arrivée des empreintes : regardée une fois de plus pour repérer les doublons
            sans_empreinte = k in cache and "h" not in cache[k] and verdict(cache[k]) == ""
            if (k not in cache or sans_empreinte) and k not in REFUS:
                a_juger[k] = ph["url"] if ph.get("pan") else vignette_commons(ph["url"])
    for m in r.get("mapillary") or []:
        k = "mly:" + m["id"]
        titres[k] = f"Mapillary {m['id']} ({m.get('auteur', '?')})"
        if k not in cache and k not in REFUS:
            a_juger[k] = None

ids_mly = [k[4:] for k, u in a_juger.items() if u is None]
if ids_mly:
    if TOKEN:
        vm = vignettes_mapillary(ids_mly, TOKEN)
        for i in ids_mly:
            a_juger["mly:" + i] = vm.get(i)
    else:
        print("MAPILLARY_TOKEN absent : photos Mapillary non jugées (donc retirées)")
a_juger = {k: u for k, u in a_juger.items() if u}
print(f"{ZONE} : {len(titres)} photos, {len(a_juger)} à analyser (modèle appris : {'oui' if W is not None else 'non'})")

incomplet = False
if a_juger:
    juge = Juge()
    cles = list(a_juger)
    debut = time.time()
    with ThreadPoolExecutor(8) as pool:
        for i in range(0, len(cles), 32):
            if time.time() > FIN:
                incomplet = True
                print(f"Temps écoulé : {len(cles) - i} photos restent pour le passage suivant")
                break
            lot = cles[i : i + 32]
            images = list(pool.map(lambda k: charger(a_juger[k]), lot))
            ok = [(k, im) for k, im in zip(lot, images) if im is not None]
            if not ok:
                continue
            for (k, _), x in zip(ok, juge.mesurer([im for _, im in ok])):
                x["r"] = score_modele(x)
                cache[k] = {"v": VERSION, "s": MODELE.get("seuil"), "h": empreinte(x["emb"]), **{c: (round(x[c], 3) if isinstance(x[c], float) else x[c]) for c in "mqbncra"}}
            if (i // 32) % 10 == 0:
                print(f"  {min(i + 32, len(cles))}/{len(cles)} analysées ({int(time.time() - debut)} s)")


def gardee(k):
    if k in REFUS:
        return False
    v = cache.get(k)
    if not v:  # pas encore jugée (temps écoulé) : gardée pour l'instant si le passage est incomplet
        return incomplet
    return verdict(v) == ""


def beaute(k):
    return cache.get(k, {}).get("b", 0)


refus = [k for k in titres if k in cache and verdict(cache[k])]
print(f"{len(refus)} photos écartées sur {len(titres)} ({sum(k in REFUS for k in titres)} refusées à la main)")
for k in refus[:60]:
    print(f"  ✗ {verdict(cache[k]):<32} b={cache[k]['b']:.1f} {titres[k][:80]}")

def sans_doublons(photos):
    """Photos déjà triées de la plus belle à la moins belle : écarte celles qui répètent une photo déjà gardée."""
    gardees, doublons = [], []
    for ph in photos:
        h = cache.get(cle(ph), {}).get("h")
        jumelle = h and next((g for g in gardees if cache.get(cle(g), {}).get("h") and ecart(h, cache[cle(g)]["h"]) <= DOUBLON_MAX), None)
        (doublons if jumelle else gardees).append(ph)
        if jumelle:
            doublons[-1] = (ph, jumelle)
    return gardees, doublons


nb_doublons = 0
for r in randos:
    photos = [ph for ph in [r.get("photo")] + (r.get("galerie") or []) if ph and ph.get("url") and gardee(cle(ph))]
    photos.sort(key=lambda ph: -beaute(cle(ph)))
    _, doublons = sans_doublons(photos)
    nb_doublons += len(doublons)
    if ESSAI:
        for ph, jumelle in doublons[:5]:
            print(f"  ≈ doublon ({ecart(cache[cle(ph)]['h'], cache[cle(jumelle)]['h'])} bits) {titres.get(cle(ph), '')[:60]}  ←→  {titres.get(cle(jumelle), '')[:60]}")
print(f"{nb_doublons} quasi-doublons écartés (la plus belle de chaque série est gardée)")

if ESSAI:
    sys.exit(0)

retirees = 0
for r in randos:
    photos = [ph for ph in [r.get("photo")] + (r.get("galerie") or []) if ph and ph.get("url")]
    gardees = [ph for ph in photos if gardee(cle(ph))]
    retirees += len(photos) - len(gardees)
    # Les plus belles d'abord, puis remises dans l'ordre du chemin (départ → arrivée)
    gardees.sort(key=lambda ph: -beaute(cle(ph)))
    gardees, doublons = sans_doublons(gardees)
    retirees += len(doublons)
    gardees = gardees[: GALERIE_MAX + 1]
    if gardees:
        tete = dict(gardees[0])
        r["photo"] = tete
        r["galerie"] = sorted(gardees[1:], key=lambda ph: ph.get("p", 0.5))
    else:
        r.pop("photo", None)
        if r.get("galerie") is not None:
            r["galerie"] = []
    if r.get("mapillary"):
        avant = len(r["mapillary"])
        r["mapillary"] = [m for m in r["mapillary"] if gardee("mly:" + m["id"])]
        retirees += avant - len(r["mapillary"])

os.makedirs(os.path.dirname(CACHE), exist_ok=True)
json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
json.dump(randos, open(FICHIER, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"Retirées : {retirees} photos. Randos avec photo : {sum(1 for r in randos if r.get('photo'))}/{len(randos)}")
if os.environ.get("GITHUB_OUTPUT"):
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"incomplet={'oui' if incomplet else 'non'}\n")
