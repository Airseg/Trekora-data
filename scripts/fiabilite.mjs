// Contrôle de fiabilité et de sécurité des randos d'une zone (après l'import).
// Écarte de l'app les randos qu'on ne veut pas proposer :
//  - alpinisme : terrain T5-T6 (échelle sac_scale OSM), via ferrata, escalade, glacier, sommet ≥ 3 500 m ;
//  - propriété privée ou terrain militaire traversé ;
//  - tracé incomplet : trou dans le tracé (morceaux d'itinéraire reliés en ligne droite) ;
//  - morceau d'itinéraire isolé : ni le départ ni l'arrivée ne sont près d'une route, d'un parking ou d'un arrêt.
// Donne aussi l'échelle de terrain (T1-T6) aux itinéraires balisés, qui n'en avaient pas.
// Les randos écartées et leurs raisons sont listées dans data/ecartees/<zone>.json (l'app ne lit pas ce fichier).
// corrections.json : « garder » = ids à ne jamais écarter (après vérification à la main).
// Usage : node scripts/fiabilite.mjs <zone> [--hors-ligne]
//   --hors-ligne : seulement les règles sans OSM (terrain déjà connu, altitude).
// Données © contributeurs OpenStreetMap (ODbL).
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// À augmenter quand les règles changent : les zones déjà contrôlées seront refaites.
export const REGLES = 1;

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const HORS_LIGNE = process.argv.includes('--hors-ligne');
const DOSSIER = process.env.DOSSIER ?? 'data';
const fichier = `${DOSSIER}/randos-${zone}.json`;
const regions = JSON.parse(await readFile('regions.json', 'utf8'));
const region = regions[zone];
if (!region) throw new Error(`Zone inconnue : ${zone}`);
let CORR = {};
try {
  CORR = JSON.parse(await readFile('scripts/corrections.json', 'utf8'))[zone] ?? {};
} catch {}
const GARDER = new Set(CORR.garder ?? []);

const ALT_MAX = 3500; // au-delà, en France : glaciers et alpinisme
const T_MAX = 4; // T5-T6 = alpinisme (escalade, glacier) : écarté. T4 reste, en Expert avec avertissement.

const UA = 'Trekora-import/0.1 (+https://github.com/Airseg/Trekora-data)';
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function overpass(query) {
  for (let essai = 0; essai < 24; essai++) {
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

// ---------- géométrie ----------
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function distSegment(p, a, b) {
  const k = Math.cos(rad(p[0]));
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return dist(p, [ay + t * dy, (ax + t * dx) / k]);
}
function echantillonner(pts, pas) {
  const out = [pts[0]];
  let reste = pas;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let d = dist(a, b);
    while (d >= reste) {
      const t = reste / d;
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push(a);
      d -= reste;
      reste = pas;
    }
    reste -= d;
  }
  out.push(pts.at(-1));
  return out;
}
const longueur = (pts) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
function dansAnneau(p, anneau) {
  let dedans = false;
  for (let i = 0, j = anneau.length - 1; i < anneau.length; j = i++) {
    const [yi, xi] = anneau[i];
    const [yj, xj] = anneau[j];
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) dedans = !dedans;
  }
  return dedans;
}
function anneaux(morceaux) {
  const restants = morceaux.map((m) => [...m]);
  const out = [];
  while (restants.length) {
    let a = restants.shift();
    for (let garde = 0; garde < 5000; garde++) {
      const fin = a.at(-1);
      if (a.length > 3 && fin[0] === a[0][0] && fin[1] === a[0][1]) break;
      const i = restants.findIndex((m) => (m[0][0] === fin[0] && m[0][1] === fin[1]) || (m.at(-1)[0] === fin[0] && m.at(-1)[1] === fin[1]));
      if (i < 0) break;
      const m = restants.splice(i, 1)[0];
      a = a.concat(m[0][0] === fin[0] && m[0][1] === fin[1] ? m.slice(1) : m.reverse().slice(1));
    }
    if (a.length > 3) out.push(a);
  }
  return out;
}

// Index en grille de segments (chemins) ou de points.
const CELL = 0.002; // ~200 m
const cle = (la, lo) => `${Math.floor(la / CELL)}:${Math.floor(lo / CELL)}`;

// ---------- règles ----------
const SAC = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
const ROUTES = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$/;
const PIETON_OK = /^(yes|designated|permissive|official)$/;
function prive(t) {
  if (PIETON_OK.test(t.foot ?? '')) return false;
  if (/^(private|no)$/.test(t.foot ?? '')) return true;
  return /^(private|no)$/.test(t.access ?? '');
}
const technique = (t) =>
  t.highway === 'via_ferrata' || t.via_ferrata_scale != null || t.climbing != null || /^(climbing|via_ferrata)$/.test(t.sport ?? '');

async function main() {
  const randos = JSON.parse(await readFile(fichier, 'utf8'));
  const [s, o, n, e] = region.bbox;
  // Les randos peuvent déborder de la zone : on prend large.
  let bs = s, bo = o, bn = n, be = e;
  for (const r of randos) for (const p of r.trace) { bs = Math.min(bs, p[0]); bn = Math.max(bn, p[0]); bo = Math.min(bo, p[1]); be = Math.max(be, p[1]); }
  bs -= 0.01; bo -= 0.01; bn += 0.01; be += 0.01;

  const chemins = new Map(); // cellule -> [a, b, idTags]
  const tags = []; // tags compacts des chemins
  const departs = new Map(); // cellule -> points (routes, parkings, arrêts)
  const zones = []; // glaciers et terrains militaires : { genre, rings }
  const ajouterDepart = (p) => { const k = cle(p[0], p[1]); if (!departs.has(k)) departs.set(k, []); departs.get(k).push(p); };

  if (!HORS_LIGNE) {
    const pas = 0.25;
    for (let la = bs; la < bn; la += pas) {
      for (let lo = bo; lo < be; lo += pas) {
        const bb = [la, lo, Math.min(la + pas, bn), Math.min(lo + pas, be)].map((x) => x.toFixed(4)).join(',');
        const ways = await overpass(`[out:json][timeout:900];way["highway"](${bb});out tags geom qt;`);
        for (const w of ways) {
          if (!w.geometry) continue;
          const t = w.tags ?? {};
          const i = tags.length;
          tags.push({ sac: SAC[t.sac_scale] ?? 0, prive: prive(t), technique: technique(t), id: w.id });
          const route = ROUTES.test(t.highway) && !/^(private|no)$/.test(t.access ?? '') && !/^(private|no)$/.test(t.motor_vehicle ?? '');
          for (let k = 1; k < w.geometry.length; k++) {
            const a = w.geometry[k - 1], b = w.geometry[k];
            if (!a || !b) continue;
            const A = [a.lat, a.lon], B = [b.lat, b.lon];
            // Le segment est rangé dans toutes les cellules qu'il touche (boîte englobante).
            const c0 = Math.floor(Math.min(A[0], B[0]) / CELL), c1 = Math.floor(Math.max(A[0], B[0]) / CELL);
            const d0 = Math.floor(Math.min(A[1], B[1]) / CELL), d1 = Math.floor(Math.max(A[1], B[1]) / CELL);
            for (let ci = c0; ci <= c1; ci++) for (let dj = d0; dj <= d1; dj++) {
              const kk = `${ci}:${dj}`;
              if (!chemins.has(kk)) chemins.set(kk, []);
              chemins.get(kk).push([A, B, i]);
            }
            if (route) { ajouterDepart(A); if (k === w.geometry.length - 1) ajouterDepart(B); }
          }
        }
        console.log(`Chemins ${bb} : ${ways.length}`);
      }
    }
    const pois = await overpass(`[out:json][timeout:900];(
      nwr["amenity"="parking"](${bs},${bo},${bn},${be});
      node["highway"="bus_stop"](${bs},${bo},${bn},${be});
      node["railway"~"^(station|halt)$"](${bs},${bo},${bn},${be});
      node["aerialway"="station"](${bs},${bo},${bn},${be});
    );out center;`);
    for (const p of pois) ajouterDepart(p.center ? [p.center.lat, p.center.lon] : [p.lat, p.lon]);
    const surfaces = await overpass(`[out:json][timeout:900];(
      way["natural"="glacier"](${bs},${bo},${bn},${be});
      relation["natural"="glacier"](${bs},${bo},${bn},${be});
      way["landuse"="military"](${bs},${bo},${bn},${be});
      relation["landuse"="military"](${bs},${bo},${bn},${be});
    );out geom;`);
    for (const el of surfaces) {
      const pts = (geo) => (geo ?? []).filter((g) => g && g.lat != null).map((g) => [g.lat, g.lon]);
      const morceaux = (el.type === 'way' ? [pts(el.geometry)] : (el.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => pts(m.geometry))).filter((m) => m.length >= 2);
      const rings = anneaux(morceaux);
      if (!rings.length) continue;
      const tout = rings.flat();
      const boite = [Math.min(...tout.map((p) => p[0])), Math.min(...tout.map((p) => p[1])), Math.max(...tout.map((p) => p[0])), Math.max(...tout.map((p) => p[1]))];
      zones.push({ genre: el.tags?.natural === 'glacier' ? 'glacier' : 'militaire', rings, boite });
    }
    console.log(`${tags.length} chemins, ${pois.length} parkings et arrêts, ${zones.length} glaciers et terrains militaires`);
  }

  // Chemin le plus proche d'un point (dans le rayon), ou null.
  const plusProche = (p, rayon) => {
    let best = null, bd = rayon;
    const ci = Math.floor(p[0] / CELL), cj = Math.floor(p[1] / CELL);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      for (const [a, b, id] of chemins.get(`${i}:${j}`) ?? []) {
        const d = distSegment(p, a, b);
        if (d < bd) { bd = d; best = id; }
      }
    }
    return best == null ? null : { id: best, d: bd };
  };
  const presDepart = (p, rayon) => {
    const r = Math.ceil(rayon / 1000 / (CELL * 111)) + 1;
    const ci = Math.floor(p[0] / CELL), cj = Math.floor(p[1] / CELL);
    for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++)
      for (const q of departs.get(`${i}:${j}`) ?? []) if (dist(p, q) <= rayon) return true;
    return false;
  };
  const dansZone = (p, genre) => zones.some((z) => z.genre === genre && p[0] >= z.boite[0] && p[0] <= z.boite[2] && p[1] >= z.boite[1] && p[1] <= z.boite[3] && z.rings.some((r) => dansAnneau(p, r)));

  const gardees = [];
  const ecartees = [];
  const compte = {};
  const PAS = 15;
  for (const r of randos) {
    const raisons = new Set();
    let terrain = r.terrain ?? 0;
    if (!HORS_LIGNE && r.trace?.length >= 2) {
      const L = longueur(r.trace);
      // Tolérance de la simplification du tracé : plus il est long, plus les points sont espacés.
      const rayon = Math.min(60, Math.max(20, (L / r.trace.length) * 0.25));
      const ech = echantillonner(r.trace, PAS);
      const prochesPts = ech.map((p) => plusProche(p, Math.max(80, rayon * 2)));
      // Suites d'au moins `min` mètres où la condition est vraie.
      const suite = (cond, min) => {
        let run = 0;
        for (let i = 0; i < ech.length; i++) {
          if (cond(i)) { run += PAS; if (run >= min) return true; } else run = 0;
        }
        return false;
      };
      const tagsA = (i) => (prochesPts[i] && prochesPts[i].d <= rayon ? tags[prochesPts[i].id] : null);
      // Terrain : passage le plus dur sur au moins 30 m.
      for (let t = 6; t > terrain; t--) if (suite((i) => (tagsA(i)?.sac ?? 0) >= t, 30)) { terrain = t; break; }
      if (suite((i) => tagsA(i)?.technique, 30)) raisons.add('via ferrata ou escalade');
      if (suite((i) => tagsA(i)?.prive, 50)) raisons.add('chemin privé');
      // Trou : plus de 250 m loin de tout chemin cartographié (morceaux reliés en ligne droite).
      if (suite((i) => !prochesPts[i] || prochesPts[i].d > Math.max(80, rayon * 2), 250)) raisons.add('tracé incomplet');
      const ech2 = ech.filter((_, i) => i % 2 === 0);
      if (ech2.filter((p) => dansZone(p, 'glacier')).length * PAS * 2 >= 30) raisons.add('glacier');
      if (ech2.filter((p) => dansZone(p, 'militaire')).length * PAS * 2 >= 100) raisons.add('terrain militaire');
      // Morceau isolé d'itinéraire balisé : ni départ ni arrivée accessibles.
      if (r.source === 'osm' && r.id.startsWith('osm-') && !presDepart(r.trace[0], 500) && !presDepart(r.trace.at(-1), 500)) raisons.add('départ isolé');
    }
    if (terrain > T_MAX) raisons.add(`terrain T${terrain}`);
    if ((r.altMax ?? 0) >= ALT_MAX) raisons.add(`altitude ${r.altMax} m`);
    if (raisons.size && !GARDER.has(r.id)) {
      for (const x of raisons) { const k = x.replace(/\d+/g, '#'); compte[k] = (compte[k] ?? 0) + 1; }
      ecartees.push({ id: r.id, nom: r.nom, raisons: [...raisons], km: r.km, altMax: r.altMax, ...(terrain ? { terrain } : {}), depart: r.trace[0] });
      continue;
    }
    if (terrain && terrain !== r.terrain) r.terrain = terrain;
    gardees.push(r);
  }

  await writeFile(fichier, JSON.stringify(gardees));
  // Les randos écartées lors d'un contrôle précédent ne sont plus dans le fichier : on les garde dans la liste.
  await mkdir(`${DOSSIER}/ecartees`, { recursive: true });
  const fEc = `${DOSSIER}/ecartees/${zone}.json`;
  let anciennes = [];
  try {
    anciennes = JSON.parse(await readFile(fEc, 'utf8')).randos ?? [];
  } catch {}
  const ids = new Set(ecartees.map((x) => x.id));
  const liste = [...anciennes.filter((x) => !ids.has(x.id) && !GARDER.has(x.id)), ...ecartees];
  await writeFile(fEc, JSON.stringify({ regles: HORS_LIGNE ? 0 : REGLES, total: liste.length, randos: liste }, null, 1) + '\n');
  console.log(`${zone} : ${gardees.length} randos gardées, ${ecartees.length} écartées`, compte);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
