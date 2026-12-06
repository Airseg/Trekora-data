// Animaux qu'on peut croiser sur chaque rando d'une zone :
// - faune sauvage : observations récentes (depuis 2005) publiées sur GBIF (données ouvertes, dont l'INPN),
//   à moins de 400 m du tracé, pour une liste d'espèces qu'un randonneur peut voir ;
// - troupeaux : le tracé traverse des pâturages ou passe près d'une ferme d'alpage (OpenStreetMap).
// Usage : node scripts/animaux.mjs <zone>
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const DOSSIER = process.env.DOSSIER ?? 'data';
const fichier = `${DOSSIER}/randos-${zone}.json`;
const region = JSON.parse(await readFile('regions.json', 'utf8'))[zone];
if (!region) throw new Error(`Zone inconnue : ${zone}`);
const [S, O, N, E] = region.bbox;
const UA = 'Trekora-import/0.1 (+https://github.com/Airseg/Trekora-data)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Espèces qu'un randonneur a des chances de voir (id utilisé par l'app → nom scientifique)
const ESPECES = {
  marmotte: 'Marmota marmota',
  bouquetin: 'Capra ibex',
  chamois: 'Rupicapra rupicapra',
  isard: 'Rupicapra pyrenaica',
  mouflon: 'Ovis gmelini',
  cerf: 'Cervus elaphus',
  chevreuil: 'Capreolus capreolus',
  sanglier: 'Sus scrofa',
  renard: 'Vulpes vulpes',
  ecureuil: 'Sciurus vulgaris',
  lievre: 'Lepus timidus',
  aigle: 'Aquila chrysaetos',
  gypaete: 'Gypaetus barbatus',
  vautour: 'Gyps fulvus',
  tetras: 'Lyrurus tetrix',
  lagopede: 'Lagopus muta',
  chocard: 'Pyrrhocorax graculus',
  salamandre: 'Salamandra salamandra',
};
const MIN_OBS = { renard: 3, sanglier: 3, chevreuil: 3, ecureuil: 3, chocard: 3 }; // espèces très communes : plusieurs observations

async function json(url) {
  for (let essai = 0; essai < 8; essai++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.ok) return await res.json();
      console.warn(`${res.status} ${url.slice(0, 120)}`);
      if (res.status === 429 || res.status >= 500) await sleep(5000 * (essai + 1));
      else return null;
    } catch (e) {
      console.warn(`${e.message} ${url.slice(0, 120)}`);
      await sleep(5000 * (essai + 1));
    }
  }
  return null;
}

// ---------- Faune : observations GBIF dans la zone ----------
const obs = []; // { id, p: [lat, lon] }
for (const [id, nom] of Object.entries(ESPECES)) {
  const m = await json(`https://api.gbif.org/v1/species/match?name=${encodeURIComponent(nom)}`);
  const cle = m?.usageKey;
  if (!cle) { console.warn(`Espèce introuvable : ${nom}`); continue; }
  let n = 0;
  for (let offset = 0; offset < 3000; offset += 300) {
    const url = `https://api.gbif.org/v1/occurrence/search?taxonKey=${cle}&decimalLatitude=${S - 0.02},${N + 0.02}&decimalLongitude=${O - 0.02},${E + 0.02}` +
      `&hasCoordinate=true&hasGeospatialIssue=false&year=2005,2030&occurrenceStatus=PRESENT&limit=300&offset=${offset}`;
    const r = await json(url);
    if (!r?.results) break;
    for (const o of r.results) {
      if (typeof o.decimalLatitude !== 'number') continue;
      if ((o.coordinateUncertaintyInMeters ?? 0) > 1000) continue;
      obs.push({ id, p: [o.decimalLatitude, o.decimalLongitude] });
      n++;
    }
    if (r.endOfRecords) break;
    await sleep(300);
  }
  console.log(`${id} : ${n} observations`);
}

// ---------- Troupeaux : pâturages et fermes d'alpage (OpenStreetMap) ----------
// OVERPASS_URL : serveur Overpass local (extraits Geofabrik, voir import-france.yml), sinon serveurs publics
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function overpass(q) {
  for (let essai = 0; essai < 15; essai++) {
    const url = OVERPASS[essai % OVERPASS.length];
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
      const t = await res.text();
      if (res.ok && t.trimStart().startsWith('{')) return JSON.parse(t).elements;
      console.warn(`Overpass ${url} : HTTP ${res.status}`);
    } catch (e) {
      console.warn(`Overpass ${url} : ${e.message}`);
    }
    await sleep(15000 * Math.min(essai + 1, 8));
  }
  return [];
}
const BB = `${S - 0.02},${O - 0.02},${N + 0.02},${E + 0.02}`;
const paturages = await overpass(`[out:json][timeout:600];(
  way["landuse"="meadow"]["meadow"~"^(pasture|agricultural)$"](${BB});
  way["landuse"="farmland"]["crop"="grass"](${BB});
  way["landuse"="grass"]["grassland"="pasture"](${BB});
);out geom;`);
const fermes = await overpass(`[out:json][timeout:300];(
  nwr["building"~"^(cowshed|stable|farm_auxiliary)$"](${BB});
  nwr["animal_keeping"](${BB});
  nwr["amenity"="animal_shelter"]["animal_shelter"="livestock"](${BB});
  nwr["shop"="farm"]["product"~"cheese|fromage"](${BB});
);out center;`);
console.log(`${paturages.length} pâturages, ${fermes.length} fermes / étables`);

// ---------- Outils ----------
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
const dist = (a, b) => {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const CELL = 0.01;
const cle = (p) => `${Math.floor(p[0] / CELL)}:${Math.floor(p[1] / CELL)}`;
function grille(items, pt) {
  const g = new Map();
  for (const it of items) {
    const k = cle(pt(it));
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(it);
  }
  return (p) => {
    const i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL);
    const out = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(...(g.get(`${i + a}:${j + b}`) ?? []));
    return out;
  };
}
const gObs = grille(obs, (o) => o.p);
const gFermes = grille(fermes.map((f) => (f.center ? [f.center.lat, f.center.lon] : [f.lat, f.lon])).filter((p) => p[0]), (p) => p);
// Pâturages : contour + boîte englobante, rangés par cases de la grille qu'ils touchent
const polys = paturages
  .filter((w) => w.geometry?.length > 3)
  .map((w) => {
    const pts = w.geometry.map((g) => [g.lat, g.lon]);
    const b = pts.reduce((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1]), Math.max(m[2], p[0]), Math.max(m[3], p[1])], [90, 180, -90, -180]);
    return { pts, b };
  });
const gPolys = new Map();
for (const poly of polys) {
  for (let i = Math.floor(poly.b[0] / CELL); i <= Math.floor(poly.b[2] / CELL); i++)
    for (let j = Math.floor(poly.b[1] / CELL); j <= Math.floor(poly.b[3] / CELL); j++) {
      const k = `${i}:${j}`;
      if (!gPolys.has(k)) gPolys.set(k, []);
      gPolys.get(k).push(poly);
    }
}
const dansPoly = (p, pts) => {
  let d = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [yi, xi] = pts[i], [yj, xj] = pts[j];
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) d = !d;
  }
  return d;
};
const dansPaturage = (p) => (gPolys.get(cle(p)) ?? []).some((poly) => p[0] >= poly.b[0] && p[0] <= poly.b[2] && p[1] >= poly.b[1] && p[1] <= poly.b[3] && dansPoly(p, poly.pts));

// Points tous les ~100 m le long du tracé
function echantillon(t) {
  const out = [];
  for (let i = 0; i < t.length; i++) {
    out.push(t[i]);
    if (i + 1 < t.length) {
      const d = dist(t[i], t[i + 1]);
      const n = Math.floor(d / 100);
      for (let k = 1; k <= n; k++) out.push([t[i][0] + ((t[i + 1][0] - t[i][0]) * k) / (n + 1), t[i][1] + ((t[i + 1][1] - t[i][1]) * k) / (n + 1)]);
    }
  }
  return out;
}

// ---------- Chaque rando ----------
const randos = JSON.parse(await readFile(fichier, 'utf8'));
let avecFaune = 0, avecTroupeaux = 0;
for (const r of randos) {
  const pts = echantillon(r.trace ?? []);
  const vus = new Map(); // id → nombre d'observations distinctes près du tracé
  const dejaVu = new Set();
  for (const p of pts) {
    for (const o of gObs(p)) {
      if (dejaVu.has(o)) continue;
      if (dist(p, o.p) <= 400) {
        dejaVu.add(o);
        vus.set(o.id, (vus.get(o.id) ?? 0) + 1);
      }
    }
  }
  const animaux = [...vus.entries()]
    .filter(([id, n]) => n >= (MIN_OBS[id] ?? 1))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([id, n]) => ({ id, n }));
  const nPat = pts.filter((p, i) => i % 2 === 0 && dansPaturage(p)).length;
  const troupeaux = nPat >= 3 || pts.some((p) => gFermes(p).some((f) => dist(p, f) <= 150));
  if (animaux.length) { r.animaux = animaux; avecFaune++; } else delete r.animaux;
  if (troupeaux) { r.troupeaux = true; avecTroupeaux++; } else delete r.troupeaux;
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${avecFaune} randos avec faune, ${avecTroupeaux} avec troupeaux, sur ${randos.length}`);
