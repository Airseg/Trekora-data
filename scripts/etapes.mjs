// Étapes le long de chaque rando d'une zone (cols, sommets, lacs, cascades, refuges, villages, eau…).
// Usage : node scripts/etapes.mjs <zone>      Données © contributeurs OpenStreetMap (ODbL).
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const DOSSIER = process.env.DOSSIER ?? 'data';
const fichier = `${DOSSIER}/randos-${zone}.json`;
const regions = JSON.parse(await readFile('regions.json', 'utf8'));
const region = regions[zone];
if (!region) throw new Error(`Zone inconnue : ${zone}`);
const [s, o, n, e] = region.bbox;
const BB = `${s - 0.05},${o - 0.05},${n + 0.05},${e + 0.05}`;

const UA = 'Trekora-import/0.1 (+https://github.com/Airseg/Trekora-data)';
// OVERPASS_URL : serveur Overpass local (extraits Geofabrik, voir import-france.yml), sinon serveurs publics
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function overpass(query) {
  for (let essai = 0; essai < 20; essai++) {
    const url = OVERPASS[essai % OVERPASS.length];
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) });
      const texte = await res.text();
      if (res.ok && texte.trimStart().startsWith('{')) return JSON.parse(texte).elements;
      console.warn(`Overpass ${url} : HTTP ${res.status}`);
    } catch (err) {
      console.warn(`Overpass ${url} : ${err.message}`);
    }
    await sleep(15000 * Math.min(essai + 1, 8));
  }
  throw new Error('Overpass indisponible');
}

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// Distance d'un point à un segment (approximation plane, suffisante à cette échelle)
function distSegment(p, a, b) {
  const k = Math.cos(rad(p[0]));
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return dist(p, [ay + t * dy, (ax + t * dx) / k]);
}


// Étapes du chemin : cols, sommets, lacs, cascades, refuges, villages, points d'eau, points de vue (+ monuments
// déjà trouvés), placées au km où on les atteint. r.etapes = [{ t, nom?, km, alt?, p: [lat, lon] }] triées par km.
const els = await overpass(`[out:json][timeout:900];(
  node["natural"="saddle"]["name"](${BB});
  node["mountain_pass"="yes"]["name"](${BB});
  node["natural"~"^(peak|volcano)$"]["name"](${BB});
  node["waterway"="waterfall"](${BB});
  nwr["tourism"~"^(alpine_hut|wilderness_hut)$"](${BB});
  node["tourism"="viewpoint"](${BB});
  node["amenity"="drinking_water"](${BB});
  node["natural"="spring"]["drinking_water"="yes"](${BB});
  node["place"~"^(village|hamlet)$"]["name"](${BB});
  node["natural"="glacier"]["name"](${BB});
);out center tags;
(way["natural"="water"]["name"](${BB}); relation["natural"="water"]["name"](${BB}););out geom tags;`);

function genre(tg) {
  if (tg.natural === 'saddle' || tg.mountain_pass === 'yes') return 'col';
  if (tg.natural === 'peak' || tg.natural === 'volcano') return 'sommet';
  if (tg.waterway === 'waterfall') return 'cascade';
  if (tg.tourism === 'alpine_hut') return 'refuge';
  if (tg.tourism === 'wilderness_hut') return 'cabane';
  if (tg.tourism === 'viewpoint') return 'vue';
  if (tg.amenity === 'drinking_water' || tg.natural === 'spring') return 'eau';
  if (tg.place) return 'village';
  if (tg.natural === 'glacier') return 'glacier';
  if (tg.natural === 'water') return /^(river|stream|canal|ditch|wastewater)$/.test(tg.water ?? '') ? null : 'lac';
  return null;
}
// Distance max au tracé pour dire « on y passe » (un lac se voit de plus loin qu'une fontaine)
const PORTEE = { col: 80, sommet: 80, cascade: 120, refuge: 100, cabane: 80, vue: 50, eau: 40, village: 150, glacier: 300, lac: 120, monument: 120 };

const CELL = 0.01;
const grille = new Map();
const poser = (pt, poi) => {
  const k = `${Math.floor(pt[0] / CELL)}:${Math.floor(pt[1] / CELL)}`;
  if (!grille.has(k)) grille.set(k, []);
  grille.get(k).push({ pt, poi });
};
let nb = 0;
for (const x of els) {
  const tg = x.tags ?? {};
  const t = genre(tg);
  if (!t) continue;
  const ele = Number(String(tg.ele ?? '').replace(',', '.'));
  const poi = { t, nom: tg.name, alt: Number.isFinite(ele) && ele > 0 ? Math.round(ele) : undefined, id: `${x.type}${x.id}` };
  nb++;
  if (t === 'lac') {
    // Les bords du lac : chaque sommet du contour compte (les contours OSM sont denses)
    const anneaux = x.geometry ? [x.geometry] : (x.members ?? []).filter((m) => m.role !== 'inner' && m.geometry).map((m) => m.geometry);
    for (const g of anneaux) for (const v of g) if (v) poser([v.lat, v.lon], poi);
  } else {
    const p = x.center ? [x.center.lat, x.center.lon] : [x.lat, x.lon];
    if (p[0]) poser(p, poi);
  }
}
console.log(`${nb} étapes possibles dans la zone`);
const autour = (p) => {
  const i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL);
  const out = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(...(grille.get(`${i + a}:${j + b}`) ?? []));
  return out;
};

// Point du tracé où l'on est quand on atteint l'étape (pour la placer sur la carte)
const arrondi = (q) => [Math.round(q[0] * 1e5) / 1e5, Math.round(q[1] * 1e5) / 1e5];
const PRIORITE = ['col', 'sommet', 'lac', 'refuge', 'cascade', 'glacier', 'monument', 'cabane', 'village', 'eau', 'vue'];
const MAX = 14;
const randos = JSON.parse(await readFile(fichier, 'utf8'));
let avec = 0, total = 0;
for (const r of randos) {
  const t = r.trace ?? [];
  if (t.length < 2) { delete r.etapes; continue; }
  const cumul = [0];
  for (let i = 1; i < t.length; i++) cumul.push(cumul[i - 1] + dist(t[i - 1], t[i]));
  const long = cumul.at(-1) || 1;
  // Le tracé importé est l'aller (la moitié des km pour un aller-retour) : on ramène sa longueur aux km affichés.
  const kmAller = r.km ? (r.allerRetour ? r.km / 2 : r.km) : long / 1000;
  const echelle = kmAller / (long / 1000);
  const trouves = new Map(); // id -> étape (premier passage)
  for (let i = 0; i < t.length - 1; i++) {
    for (const { pt, poi } of autour(t[i])) {
      if (trouves.has(poi.id)) continue;
      if (distSegment(pt, t[i], t[i + 1]) <= PORTEE[poi.t]) {
        const km = Math.round(((cumul[i] / 1000) * echelle) * 10) / 10;
        trouves.set(poi.id, { t: poi.t, nom: poi.nom, km, alt: poi.alt, p: arrondi(t[i]) });
      }
    }
  }
  for (const m of r.monuments ?? []) {
    let best = Infinity, bi = 0;
    for (let i = 0; i < t.length - 1; i++) {
      const d = distSegment(m.p, t[i], t[i + 1]);
      if (d < best) { best = d; bi = i; }
    }
    trouves.set(`m:${m.nom}`, { t: 'monument', nom: m.nom, km: Math.round(((cumul[bi] / 1000) * echelle) * 10) / 10, p: arrondi(t[bi]) });
  }
  // Pas deux étapes du même genre à moins de 300 m (fontaines, points de vue…) ; les sans-nom passent après.
  let liste = [...trouves.values()].sort((a, b) => a.km - b.km);
  const gardees = [];
  for (const e of liste) {
    const proche = gardees.find((g) => g.t === e.t && Math.abs(g.km - e.km) < 0.3);
    if (proche) { if (!proche.nom && e.nom) Object.assign(proche, e); continue; }
    gardees.push(e);
  }
  liste = gardees;
  if (liste.length > MAX) {
    const rang = (e) => PRIORITE.indexOf(e.t) * 2 + (e.nom ? 0 : 1);
    liste = [...liste].sort((a, b) => rang(a) - rang(b)).slice(0, MAX).sort((a, b) => a.km - b.km);
  }
  for (const e of liste) { if (!e.nom) delete e.nom; if (e.alt === undefined) delete e.alt; }
  if (liste.length) { r.etapes = liste; avec++; total += liste.length; } else delete r.etapes;
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${avec} randos sur ${randos.length} ont des étapes (${total} étapes au total)`);
