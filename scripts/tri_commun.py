# Outils communs au tri des photos (tri-images.py) et à l'apprentissage sur les refus de Romane (apprendre-tri.py).
# Tout est gratuit et tourne sur le processeur de GitHub Actions :
#  - CLIP ViT-L/14 (OpenAI) : « ce que montre la photo » (empreinte de 768 nombres) ;
#  - prédicteur de beauté LAION (improved-aesthetic-predictor, licence Apache 2.0) : note de 1 à 10 ;
#  - netteté (flou) et couleurs (noir et blanc, sépia) mesurées directement sur l'image.
import hashlib
import io
import os
import time
import urllib.parse

import numpy as np
import requests
import torch
from PIL import Image, ImageFilter

MODELE = "openai/clip-vit-large-patch14"
BEAUTE_URL = "https://github.com/christophschuhmann/improved-aesthetic-predictor/raw/main/sac+logos+ava1-l14-linearMSE.pth"
UA = {"User-Agent": "Trekora-data (github.com/Airseg/Trekora-data)"}

# Ce qu'on veut voir : des paysages et des sentiers vus en marchant, qui donnent envie.
BONS = [
    "a beautiful mountain landscape",
    "a scenic view from a hiking trail",
    "a footpath through beautiful nature",
    "a clear mountain lake",
    "a forest path in sunlight",
    "a waterfall in nature",
    "a panoramic view from a mountain summit",
    "a green valley seen from above",
    "a rocky mountain ridge under a blue sky",
    "an alpine meadow with mountains",
    "a snowy mountain landscape",
    "a river flowing through a gorge",
    "a coastal path above the sea and cliffs",
    "a small mountain hut in a wild landscape",
    "rolling hills and countryside landscape",
    "a sea of clouds above mountains",
    "a wide sharp landscape photo with vivid colors",
]
# Ce que Romane ne veut pas (5, 7 et 11 déc.).
MAUVAIS = [
    "a ski resort with ski lifts",
    "skiers on a ski slope",
    "a group of people posing for a photo",
    "a portrait of a person",
    "people standing close to the camera",
    "hikers in the foreground",
    "a climber on a rock wall",
    "a car",
    "cars parked on a road",
    "a paved road with traffic",
    "a city street",
    "houses in a village",
    "a building facade",
    "a church or a chapel",
    "a castle",
    "a monument or a statue",
    "an airplane",
    "a train or a bus",
    "a boat on the water",
    "a harbour with boats",
    "a sports field or stadium",
    "a room interior",
    "a shop or a restaurant",
    "a parking lot",
    "a map or a diagram",
    "a drawing or a painting",
    "a scanned document or a page of text",
    "an old black and white photograph",
    "a sepia vintage photo",
    "a distorted 360 degree panorama",
    "a fisheye photo",
    "a blurry out of focus photo",
    "a dark underexposed photo",
    "a tilted photo with a slanted horizon",
    "a close-up of a flower",
    "a close-up of a plant",
    "a close-up of a rock or a stone",
    "a close-up of an insect",
    "an animal close-up",
    "food on a plate",
    "a sign with text",
    "an information board",
    "a boundary stone or a stone marker",
    "a cross or a wayside shrine",
    "a fountain or a wash house",
    "a construction site",
    "a factory or industrial site",
    "a photo taken through a car windscreen",
    "a desert canyon in the United States",
]


def vignette_commons(url_ou_nom, largeur=1280):
    """Vignette Commons (taille standard, les autres sont freinées) à partir d'une adresse ou d'un nom de fichier."""
    s = str(url_ou_nom).split("?")[0]
    if s.startswith("http"):
        if "/thumb/" in s and "px-" in s:
            tete, fin = s.rsplit("/", 1)
            return f"{tete}/{largeur}px-{fin.split('px-', 1)[1]}"
        if "upload.wikimedia.org" in s and "/commons/" in s:
            nom = s.rsplit("/", 1)[1]
            return vignette_commons(urllib.parse.unquote(nom), largeur)
        return s
    nom = urllib.parse.unquote(s).replace(" ", "_")
    h = hashlib.md5(nom.encode("utf-8")).hexdigest()
    q = urllib.parse.quote(nom)
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{h[0]}/{h[:2]}/{q}/{largeur}px-{q}"


def vignettes_mapillary(ids, token):
    out = {}
    for i in range(0, len(ids), 50):
        lot = ids[i : i + 50]
        for essai in range(4):
            try:
                r = requests.get(
                    "https://graph.mapillary.com/",
                    params={"ids": ",".join(lot), "fields": "thumb_1024_url"},
                    headers={"Authorization": f"OAuth {token}"},
                    timeout=60,
                )
                if r.ok:
                    for k, v in r.json().items():
                        if v.get("thumb_1024_url"):
                            out[k] = v["thumb_1024_url"]
                    break
            except Exception as e:  # noqa: BLE001
                print("Mapillary :", e)
            time.sleep(3 * (essai + 1))
    return out


def charger(url):
    # Wikimedia freine les téléchargements (HTTP 429), surtout pour les vignettes pas encore générées :
    # on réessaie longtemps, en attendant le temps demandé.
    for essai in range(9):
        try:
            r = requests.get(url, headers=UA, timeout=30)
            if r.status_code == 429:
                time.sleep(min(90, int(r.headers.get("Retry-After", "10") or 10)) + essai * 6)
                continue
            if r.ok:
                im = Image.open(io.BytesIO(r.content)).convert("RGB")
                if max(im.size) > 800:
                    im.thumbnail((800, 800))
                return im
            if r.status_code in (404, 400):
                return None
        except Exception:  # noqa: BLE001
            time.sleep(2 + essai * 3)
    return None


def nettete(im):
    """Variance du laplacien sur l'image en gris (320 px de large) : faible = floue."""
    g = im.convert("L")
    g = g.resize((320, max(1, int(320 * g.height / g.width))))
    a = np.asarray(g.filter(ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], 1, 128)), dtype=np.float32)
    return float(a.var())


def couleurs(im):
    """Indice de couleur de Hasler et Süsstrunk : < 10 = noir et blanc ou presque, sépia."""
    a = np.asarray(im.resize((160, max(1, int(160 * im.height / im.width)))), dtype=np.float32)
    rg = a[..., 0] - a[..., 1]
    yb = 0.5 * (a[..., 0] + a[..., 1]) - a[..., 2]
    return float(np.hypot(rg.std(), yb.std()) + 0.3 * np.hypot(rg.mean(), yb.mean()))


class Juge:
    """Charge les modèles une fois, puis calcule les mesures de chaque image."""

    def __init__(self):
        from transformers import CLIPModel, CLIPProcessor

        torch.set_num_threads(os.cpu_count() or 4)
        self.modele = CLIPModel.from_pretrained(MODELE).eval()
        self.proc = CLIPProcessor.from_pretrained(MODELE)
        with torch.no_grad():
            ti = self.proc(text=[f"a photo of {t}" for t in BONS + MAUVAIS], return_tensors="pt", padding=True)
            t = self.modele.get_text_features(**ti)
            self.textes = t / t.norm(dim=-1, keepdim=True)
        # Prédicteur de beauté (couches linéaires sur l'empreinte CLIP ViT-L/14)
        chemin = os.path.join(os.environ.get("HF_HOME", "/tmp"), "beaute-l14.pth")
        if not os.path.exists(chemin):
            r = requests.get(BEAUTE_URL, headers=UA, timeout=120)
            r.raise_for_status()
            open(chemin, "wb").write(r.content)
        etat = torch.load(chemin, map_location="cpu")
        self.beaute = torch.nn.Sequential(
            torch.nn.Linear(768, 1024), torch.nn.Dropout(0.2), torch.nn.Linear(1024, 128), torch.nn.Dropout(0.2),
            torch.nn.Linear(128, 64), torch.nn.Dropout(0.1), torch.nn.Linear(64, 16), torch.nn.Linear(16, 1),
        )
        self.beaute.load_state_dict({k.replace("layers.", ""): v for k, v in etat.items()})
        self.beaute.eval()

    def mesurer(self, images):
        """Pour chaque image : empreinte (768), part « mauvais », pire défaut, beauté, netteté, couleurs."""
        with torch.no_grad():
            ii = self.proc(images=images, return_tensors="pt")
            e = self.modele.get_image_features(**ii)
            e = e / e.norm(dim=-1, keepdim=True)
            probs = (100.0 * e @ self.textes.T).softmax(dim=-1)
            notes = self.beaute(e).squeeze(-1)
        nb = len(BONS)
        out = []
        for im, emb, p, b in zip(images, e, probs, notes):
            out.append({
                "emb": emb.numpy().astype(np.float32),
                "m": float(p[nb:].sum()),
                "q": MAUVAIS[int(p[nb:].argmax())],
                "b": float(b),
                "n": nettete(im),
                "c": couleurs(im),
                "a": im.width / max(1, im.height),
            })
        return out


def variables(x):
    """Vecteur donné au modèle appris : empreinte + mesures (mises à une échelle comparable)."""
    return np.concatenate([x["emb"], [x["m"] * 4, (x["b"] - 5) / 2, np.log1p(x["n"]) / 4 - 1, min(x["c"], 80) / 40 - 1]]).astype(np.float32)
