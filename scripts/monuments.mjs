// Ajoute aux randos d'une zone les monuments et le patrimoine à voir en chemin (forts, châteaux, ruines,
// chapelles, tours, sites archéologiques…), à moins de 120 m du tracé : envie « patrimoine » + liste « monuments ».
// Usage : node scripts/monuments.mjs <zone>      Données © contributeurs OpenStreetMap (ODbL).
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

// Ce qu'on garde, et comment on le nomme sur la fiche
const GENRES = {
  castle: 'chateau', fort: 'fort', fortification: 'fort', ruins: 'ruines', monument: 'monument', memorial: 'memorial',
  archaeological_site: 'archeo', tower: 'tour', church: 'eglise', chapel: 'chapelle', monastery: 'abbaye', manor: 'manoir',
  city_gate: 'porte', aqueduct: 'aqueduc', bridge: 'pont', mine: 'mine', citywalls: 'remparts', abbey: 'abbaye',
};
const els = await overpass(`[out:json][timeout:600];(
  nwr["historic"~"^(${Object.keys(GENRES).join('|')})$"]["name"](${BB});
  nwr["military"="bunker"]["historic"]["name"](${BB});
);out center tags;`);
const pois = els
  .map((x) => {
    const h = x.tags.historic;
    const genre = h === 'castle' && /^(fortress|defensive)$/.test(x.tags.castle_type ?? '') ? 'fort' : GENRES[h] ?? 'monument';
    return { p: x.center ? [x.center.lat, x.center.lon] : [x.lat, x.lon], nom: x.tags.name, genre };
  })
  .filter((x) => x.p[0] && x.nom && !/^(croix|calvaire|plaque|stèle|borne)\b/i.test(x.nom));
console.log(`${pois.length} monuments dans la zone`);

// Grille pour trouver vite les monuments proches d'un point
const CELL = 0.01;
const grille = new Map();
for (const m of pois) {
  const k = `${Math.floor(m.p[0] / CELL)}:${Math.floor(m.p[1] / CELL)}`;
  if (!grille.has(k)) grille.set(k, []);
  grille.get(k).push(m);
}
const autour = (p) => {
  const i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL);
  const out = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(...(grille.get(`${i + a}:${j + b}`) ?? []));
  return out;
};

const randos = JSON.parse(await readFile(fichier, 'utf8'));
let avec = 0;
for (const r of randos) {
  const t = r.trace ?? [];
  const trouves = new Map();
  for (let i = 0; i < t.length; i++) {
    for (const m of autour(t[i])) {
      if (trouves.has(m.nom)) continue;
      const d = i + 1 < t.length ? distSegment(m.p, t[i], t[i + 1]) : dist(m.p, t[i]);
      if (d <= 120) trouves.set(m.nom, { nom: m.nom, genre: m.genre, p: [Math.round(m.p[0] * 1e5) / 1e5, Math.round(m.p[1] * 1e5) / 1e5] });
    }
  }
  const liste = [...trouves.values()].slice(0, 6);
  const envies = new Set(r.envies ?? []);
  if (liste.length) {
    r.monuments = liste;
    envies.add('patrimoine');
    avec++;
  } else {
    delete r.monuments;
    envies.delete('patrimoine');
  }
  r.envies = [...envies];
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${avec} randos sur ${randos.length} passent près d'un monument`);
