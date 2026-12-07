# Tri des photos par ANALYSE D'IMAGE (modèle CLIP, gratuit, tourne sur le processeur de GitHub Actions).
# Le filtre sur les titres ne suffit pas : on regarde la photo elle-même et on écarte ce qu'on ne verra
# pas en marchant (station de ski, gens, voitures, routes, maisons, bâtiments, avions, intérieurs…).
# Usage : python scripts/tri-images.py <zone>   (ESSAI=1 : n'écrit rien, affiche seulement les verdicts)
# Les verdicts sont gardés dans data/tri/<zone>.json : une photo déjà jugée n'est plus téléchargée.
import io
import json
import os
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

import requests
import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

ZONE = sys.argv[1]
DOSSIER = os.environ.get("DOSSIER", "data")
FICHIER = f"{DOSSIER}/randos-{ZONE}.json"
CACHE = f"{DOSSIER}/tri/{ZONE}.json"
ESSAI = os.environ.get("ESSAI") == "1"
TOKEN = os.environ.get("MAPILLARY_TOKEN", "")
GALERIE_MAX = int(os.environ.get("GALERIE_GARDER", "10"))
FIN = time.time() + float(os.environ.get("TRI_MAX_MIN", "12" if os.environ.get("ESSAI") == "1" else "60")) * 60
SEUIL = float(os.environ.get("TRI_SEUIL", "0.6"))  # part « hors rando » au-delà de laquelle on écarte
UA = {"User-Agent": "Trekora-data (github.com/Airseg/Trekora-data)"}

# Ce qu'on veut voir : des paysages et des sentiers vus en marchant.
BONS = [
    "a mountain landscape",
    "a view from a hiking trail",
    "a footpath through nature",
    "a mountain lake",
    "a forest path",
    "a waterfall in nature",
    "a view from a mountain summit",
    "a valley seen from above",
    "a rocky mountain ridge",
    "an alpine meadow with mountains",
    "a snowy mountain landscape",
    "a river in a gorge",
    "a coastal path above the sea",
    "a small mountain hut in the wilderness",
    "old stone ruins in the countryside",
    "hills and countryside landscape",
    "a snowy mountain view in winter",
    "a sea of clouds above mountains",
    "a mountain hut in winter",
    "a hiker walking on a trail seen from far away",
]
# Ce que Romane ne veut pas (5 et 7 déc.).
MAUVAIS = [
    "a ski resort with ski lifts",
    "skiers on a ski slope",
    "a group of people posing for a photo",
    "a portrait of a person",
    "people standing close to the camera",
    "a car",
    "cars parked on a road",
    "a motorway or highway",
    "a paved road with traffic",
    "a city street",
    "houses in a town",
    "a building facade",
    "an apartment building",
    "a laundromat",
    "an airplane",
    "an airport",
    "a train or a bus",
    "a sports field or stadium",
    "a room interior",
    "a shop or a restaurant",
    "a parking lot",
    "a map or a diagram",
    "a close-up of a flower",
    "a close-up of an insect",
    "food on a plate",
    "a sign with text",
    "a construction site",
    "a factory or industrial site",
]


def cle_commons(url):
    return url.split("?")[0]


def vignette_commons(url):
    # https://…/thumb/x/xy/Nom.jpg/1280px-Nom.jpg → 336 px de large, assez pour l'analyse
    base = url.split("?")[0]
    if "/thumb/" in base and "px-" in base:
        tete, fin = base.rsplit("/", 1)
        return f"{tete}/330px-{fin.split('px-', 1)[1]}"  # taille standard (les autres sont freinées)
    return base


def vignettes_mapillary(ids):
    out = {}
    for i in range(0, len(ids), 50):
        lot = ids[i : i + 50]
        for essai in range(4):
            try:
                r = requests.get(
                    "https://graph.mapillary.com/",
                    params={"ids": ",".join(lot), "fields": "thumb_256_url"},
                    headers={"Authorization": f"OAuth {TOKEN}"},
                    timeout=60,
                )
                if r.ok:
                    for k, v in r.json().items():
                        if v.get("thumb_256_url"):
                            out[k] = v["thumb_256_url"]
                    break
            except Exception as e:  # noqa: BLE001
                print("Mapillary :", e)
            time.sleep(3 * (essai + 1))
    return out


def charger(url):
    for essai in range(4):
        try:
            r = requests.get(url, headers=UA, timeout=20)
            if r.status_code == 429:
                time.sleep(min(30, int(r.headers.get("Retry-After", "5") or 5)) + essai * 5)
                continue
            if r.ok:
                return Image.open(io.BytesIO(r.content)).convert("RGB")
            return None
        except Exception:  # noqa: BLE001
            time.sleep(2 + essai * 3)
    return None


randos = json.load(open(FICHIER, encoding="utf-8"))
cache = json.load(open(CACHE, encoding="utf-8")) if os.path.exists(CACHE) else {}

# Toutes les photos de la zone : principale, galerie, Mapillary
a_juger = {}  # cle -> url de vignette (ou None pour Mapillary, résolu ensuite)
titres = {}
for r in randos:
    for ph in [r.get("photo")] + (r.get("galerie") or []):
        if ph and ph.get("url"):
            k = cle_commons(ph["url"])
            titres[k] = urllib.parse.unquote(str(ph.get("page", k)).split("File:")[-1])
            if k not in cache:
                a_juger[k] = vignette_commons(ph["url"])
    for m in r.get("mapillary") or []:
        k = "mly:" + m["id"]
        titres[k] = f"Mapillary {m['id']} ({m.get('auteur', '?')})"
        if k not in cache:
            a_juger[k] = None

ids_mly = [k[4:] for k, u in a_juger.items() if u is None]
if ids_mly:
    if TOKEN:
        vm = vignettes_mapillary(ids_mly)
        for i in ids_mly:
            a_juger["mly:" + i] = vm.get(i)
    else:
        print("MAPILLARY_TOKEN absent : photos Mapillary non jugées")
a_juger = {k: u for k, u in a_juger.items() if u}
print(f"{ZONE} : {len(titres)} photos, {len(a_juger)} à analyser ({len(titres) - len(a_juger)} déjà jugées ou sans vignette)")

incomplet = False
if a_juger:
    modele = CLIPModel.from_pretrained("openai/clip-vit-base-patch32").eval()
    proc = CLIPProcessor.from_pretrained("openai/clip-vit-base-patch32")
    textes = [f"a photo of {t}" for t in BONS + MAUVAIS]
    with torch.no_grad():
        ti = proc(text=textes, return_tensors="pt", padding=True)
        emb_t = modele.get_text_features(**ti)
        emb_t = emb_t / emb_t.norm(dim=-1, keepdim=True)
    nb = len(BONS)
    cles = list(a_juger)
    debut = time.time()
    with ThreadPoolExecutor(6) as pool:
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
            with torch.no_grad():
                ii = proc(images=[im for _, im in ok], return_tensors="pt")
                emb_i = modele.get_image_features(**ii)
                emb_i = emb_i / emb_i.norm(dim=-1, keepdim=True)
                probs = (100.0 * emb_i @ emb_t.T).softmax(dim=-1)
            for (k, _), p in zip(ok, probs):
                mauvais = float(p[nb:].sum())
                pire = MAUVAIS[int(p[nb:].argmax())]
                cache[k] = {"m": round(mauvais, 3), "q": pire if mauvais >= SEUIL else ""}
            if (i // 32) % 10 == 0:
                print(f"  {min(i + 32, len(cles))}/{len(cles)} analysées ({int(time.time() - debut)} s)")

def mauvaise(k):
    v = cache.get(k)
    return bool(v) and v["m"] >= SEUIL

ecartees = sorted({k for k in titres if mauvaise(k)})
print(f"{len(ecartees)} photos écartées sur {len(titres)}")
for k in ecartees[:80]:
    print(f"  ✗ {cache[k]['m']:.2f} {cache[k]['q']:<34} {titres[k][:90]}")

if ESSAI:
    sys.exit(0)

principales = galerie = mly = 0
for r in randos:
    gal = [g for g in (r.get("galerie") or []) if not mauvaise(cle_commons(g["url"]))]
    galerie += len(r.get("galerie") or []) - len(gal)
    if len(gal) > GALERIE_MAX:  # on garde des photos réparties sur tout le chemin
        pas = len(gal) / GALERIE_MAX
        gal = [gal[int(i * pas)] for i in range(GALERIE_MAX)]
    if r.get("galerie") is not None:
        r["galerie"] = gal
    if r.get("photo") and mauvaise(cle_commons(r["photo"]["url"])):
        principales += 1
        if gal:  # la meilleure photo du chemin devient la photo principale
            g = dict(gal[0])
            g.pop("p", None)
            r["photo"] = g
            r["galerie"] = gal[1:]
        else:
            del r["photo"]
    if r.get("mapillary"):
        avant = len(r["mapillary"])
        r["mapillary"] = [m for m in r["mapillary"] if not mauvaise("mly:" + m["id"])]
        mly += avant - len(r["mapillary"])

os.makedirs(os.path.dirname(CACHE), exist_ok=True)
json.dump(cache, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
json.dump(randos, open(FICHIER, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"Retirées : {principales} principales, {galerie} de galerie, {mly} Mapillary")
if os.environ.get("GITHUB_OUTPUT"):
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        f.write(f"incomplet={'oui' if incomplet else 'non'}\n")
