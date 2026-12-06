// Import des vraies randos depuis OpenStreetMap (itinéraires balisés) pour une région,
// avec le dénivelé calculé par l'altimétrie IGN. Tout est gratuit.
// Usage : node scripts/import-osm.mjs grenoble
// Résultat : assets/data/randos-<region>.json
// Données © contributeurs OpenStreetMap (ODbL), altitudes © IGN.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const REGIONS = {
  // sud, ouest, nord, est
  grenoble: { bbox: [44.75, 5.45, 45.45, 6.35], nom: 'Autour de Grenoble' },
  // Zones de taille proche de Grenoble (au-delà, les téléchargements dépassent le temps de GitHub).
  annecy: { bbox: [45.45, 5.75, 46.15, 6.55], nom: 'Annecy, Aravis et Bauges' },
  chamonix: { bbox: [45.75, 6.55, 46.45, 7.15], nom: 'Mont-Blanc et Chablais' },
};

// Zones supplémentaires (découpage de la France) : regions.json à la racine, s'il existe.
try {
  Object.assign(REGIONS, JSON.parse(await readFile('regions.json', 'utf8')));
} catch {}

const regionId = process.argv[2] ?? 'grenoble';
const region = REGIONS[regionId];
if (!region) throw new Error(`Région inconnue : ${regionId}`);
const BB = region.bbox.join(',');
const UA = 'Trekora-import/0.1 (open data hiking app)';
// OVERPASS_URL : serveur Overpass local (extraits Geofabrik, voir import-france.yml), sinon serveurs publics
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const ALTI = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';

const CORR = JSON.parse(await readFile(new URL('./corrections.json', import.meta.url), 'utf8').catch(() => '{}'))[regionId] ?? {};
const SURVEILLER = CORR.surveiller?.length ? new RegExp(CORR.surveiller.join('|'), 'i') : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cache disque des réponses Overpass : les tranches suivantes le récupèrent (cache GitHub)
// et ne retéléchargent pas tout (avant : ~1 h 45 de téléchargements à chaque tranche).
const CACHE = '.cache-osm';
async function overpass(query) {
  const fichier = `${CACHE}/${createHash('sha1').update(query).digest('hex')}.json`;
  try {
    return JSON.parse(await readFile(fichier, 'utf8'));
  } catch {}
  const elements = await overpassReseau(query);
  try {
    await mkdir(CACHE, { recursive: true });
    await writeFile(fichier, JSON.stringify(elements));
  } catch {}
  return elements;
}

async function overpassReseau(query) {
  // Les serveurs Overpass publics saturent parfois (« at capacity ») : on patiente longtemps
  // (jusqu'à ~1 h 15 en tout, en tournant entre les serveurs) plutôt que d'abandonner la zone.
  for (let essai = 0; essai < 30; essai++) {
    const url = OVERPASS[essai % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      const texte = await res.text();
      if (res.ok && texte.trimStart().startsWith('{')) return JSON.parse(texte).elements;
      console.warn(`Overpass ${url} : HTTP ${res.status} ${texte.slice(0, 120).replace(/\s+/g, ' ')}`);
    } catch (e) {
      console.warn(`Overpass ${url} : ${e.message}`);
    }
    await sleep(Math.min(15000 * (essai + 1), 180000) + Math.random() * 10000);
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
const longueur = (pts) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);

// Relie les chemins d'une relation bout à bout, dans le bon sens.
function chainer(ways) {
  const segs = ways.filter((w) => w.length > 1).map((w) => w.slice());
  if (!segs.length) return [];
  const line = segs.shift();
  // Oriente le premier chemin vers le suivant.
  if (segs.length) {
    const n = segs[0];
    const dEnd = Math.min(dist(line.at(-1), n[0]), dist(line.at(-1), n.at(-1)));
    const dStart = Math.min(dist(line[0], n[0]), dist(line[0], n.at(-1)));
    if (dStart < dEnd) line.reverse();
  }
  while (segs.length) {
    const end = line.at(-1);
    let best = 0, bestD = Infinity, rev = false;
    segs.forEach((s, i) => {
      const d0 = dist(end, s[0]);
      const d1 = dist(end, s.at(-1));
      if (d0 < bestD) { bestD = d0; best = i; rev = false; }
      if (d1 < bestD) { bestD = d1; best = i; rev = true; }
    });
    if (bestD > 2000) break; // morceau trop éloigné : on s'arrête là
    const s = segs.splice(best, 1)[0];
    if (rev) s.reverse();
    line.push(...(bestD < 1 ? s.slice(1) : s));
  }
  return line;
}

// Simplification Douglas-Peucker (tolérance en mètres).
function simplifier(pts, tol) {
  if (pts.length < 3) return pts;
  const lat0 = rad(pts[0][0]);
  const xy = pts.map((p) => [rad(p[1]) * R * Math.cos(lat0), rad(p[0]) * R]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      // Boucle (départ = arrivée) : on mesure simplement l'écart au point de départ.
      const d = L < 1 ? Math.hypot(xy[i][0] - ax, xy[i][1] - ay) : Math.abs(dy * xy[i][0] - dx * xy[i][1] + bx * ay - by * ax) / L;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Points réguliers le long du tracé (pour l'altitude et les envies).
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

// ---------- altitude IGN ----------
async function altitudes(pts) {
  const res = [];
  for (let i = 0; i < pts.length; i += 1000) {
    const lot = pts.slice(i, i + 1000);
    const body = {
      lon: lot.map((p) => p[1].toFixed(6)).join('|'),
      lat: lot.map((p) => p[0].toFixed(6)).join('|'),
      resource: 'ign_rge_alti_wld',
      delimiter: '|',
      indent: 'false',
      measures: 'false',
      zonly: 'true',
    };
    let ok = false;
    for (let essai = 0; essai < 4 && !ok; essai++) {
      try {
        const r = await fetch(ALTI, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (r.ok) {
          const j = await r.json();
          res.push(...j.elevations.map((e) => (typeof e === 'number' ? e : e.z)));
          ok = true;
        } else {
          console.warn(`Altimétrie : HTTP ${r.status}`);
          await sleep(2000 * (essai + 1));
        }
      } catch (e) {
        console.warn(`Altimétrie : ${e.message}`);
        await sleep(2000 * (essai + 1));
      }
    }
    if (!ok) return null;
    await sleep(250);
  }
  return res;
}

function denivele(z) {
  const v = z.filter((x) => x > -1000);
  if (v.length < 2) return null;
  // Lissage léger pour ne pas compter le « bruit » du terrain.
  const s = v.map((_, i) => {
    const w = v.slice(Math.max(0, i - 2), i + 3);
    return w.reduce((a, b) => a + b, 0) / w.length;
  });
  let up = 0, down = 0;
  for (let i = 1; i < s.length; i++) {
    const d = s[i] - s[i - 1];
    if (d > 0) up += d; else down -= d;
  }
  return { up: Math.round(up / 10) * 10, down: Math.round(down / 10) * 10, max: Math.round(Math.max(...v)), min: Math.round(Math.min(...v)) };
}

// ---------- règles TREKORA ----------
// Durée de marche (méthode suisse/DIN 33466).
function dureeHeures(km, up, down) {
  const h = km / 4;
  const v = up / 300 + down / 500;
  return Math.max(h, v) + Math.min(h, v) / 2;
}

const NIVEAUX = ['balade', 'facile', 'moyen', 'difficile', 'expert'];
// Difficulté du terrain (échelle T1 à T6 des sentiers OSM, passage le plus dur du parcours).
// T6 = expert ; T5 = au moins difficile, expert si l'effort est déjà difficile ; T4 = au moins difficile ; T3 = au moins moyen.
function avecTerrain(niv, sac) {
  const i = NIVEAUX.indexOf(niv);
  if (sac >= 6) return 'expert';
  if (sac >= 5) return i >= 3 ? 'expert' : 'difficile';
  if (sac >= 4) return i < 3 ? 'difficile' : niv;
  if (sac >= 3) return i < 2 ? 'moyen' : niv;
  return niv;
}
// Treks : la durée totale compte aussi (même règle que l'app, niveauDuree dans src/data/randos.ts).
function niveauTrek(niv, jours, up) {
  const plus = (b) => (NIVEAUX.indexOf(b) > NIVEAUX.indexOf(niv) ? b : niv);
  if (jours >= 5) return plus(up >= 2500 ? 'expert' : 'difficile');
  if (jours >= 3) return plus(up >= 2500 ? 'difficile' : 'moyen');
  return niv;
}
function niveau(heures, up, km) {
  let n;
  if (heures <= 1.5 && up <= 200) n = 0;
  else if (heures <= 3 && up <= 500) n = 1;
  else if (heures <= 5.5 && up <= 1000) n = 2;
  else if (heures <= 9.5 && up <= 1800) n = 3; // au-delà : très longue journée = expert
  else n = 4;
  if (km > 0 && up / km > 180 && n < 4) n += 1; // très raide
  return NIVEAUX[n];
}

// Index en grille pour trouver vite les points proches d'un tracé.
function grille(elements, cell = 0.01) {
  const g = new Map();
  for (const e of elements) {
    const k = `${Math.floor(e.lat / cell)}:${Math.floor(e.lon / cell)}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(e);
  }
  return {
    proches(p, rayon) {
      const out = [];
      const r = Math.ceil(rayon / 1000 / (cell * 111)) ;
      const ci = Math.floor(p[0] / cell), cj = Math.floor(p[1] / cell);
      for (let i = ci - r; i <= ci + r; i++)
        for (let j = cj - r; j <= cj + r; j++)
          for (const e of g.get(`${i}:${j}`) ?? []) if (dist(p, [e.lat, e.lon]) <= rayon) out.push(e);
      return out;
    },
  };
}


// ---------- Réseau de sentiers et calcul d'itinéraire ----------
const SAC = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
const POIDS = { path: 1, footway: 1, steps: 1.2, bridleway: 1, track: 1.1, unclassified: 1.6, residential: 1.6, service: 1.6, living_street: 1.6, pedestrian: 1.2, tertiary: 2.5 };

class Tas {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(v, k) {
    const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v; const top = V[0]; const lk = K.pop(), lv = V.pop();
    if (K.length) {
      let i = 0; const n = K.length;
      while (true) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= lk) break; K[i] = K[c]; V[i] = V[c]; i = c; }
      K[i] = lk; V[i] = lv;
    }
    return top;
  }
}

async function chargerSentiers(bbox) {
  const [s0, w0, n0, e0] = bbox;
  const pas = 0.125;
  const idx = new Map();
  const lat = [], lon = [];
  const A = [], B = [], C = [], L = [], S = [];
  const vusWays = new Set();
  const noeud = (id, la, lo) => {
    let i = idx.get(id);
    if (i === undefined) { i = lat.length; idx.set(id, i); lat.push(la); lon.push(lo); }
    return i;
  };
  for (let la = s0; la < n0 - 1e-9; la += pas) {
    for (let lo = w0; lo < e0 - 1e-9; lo += pas) {
      const bb = [la, lo, Math.min(la + pas, n0), Math.min(lo + pas, e0)].map((x) => x.toFixed(4)).join(',');
      const ways = await overpass(`[out:json][timeout:300];way["highway"~"^(path|footway|steps|bridleway|track|unclassified|residential|service|living_street|pedestrian|tertiary)$"]["access"!~"^(private|no)$"]["foot"!~"^(no|private)$"](${bb});out body geom qt;`);
      let n = 0;
      for (const w of ways) {
        if (vusWays.has(w.id) || !w.geometry || !w.nodes) continue;
        vusWays.add(w.id);
        const t = w.tags ?? {};
        // On évite les passages techniques quand un sentier plus simple existe (T4 ×2, T5 ×4, T6 ×8).
        const poids = (POIDS[t.highway] ?? 1.5) * ({ 4: 2, 5: 4, 6: 8 }[SAC[t.sac_scale]] ?? 1);
        const sac = SAC[t.sac_scale] ?? 0;
        let prev = -1, prevP = null;
        for (let k = 0; k < w.nodes.length; k++) {
          const g = w.geometry[k];
          if (!g) { prev = -1; continue; }
          const i = noeud(w.nodes[k], g.lat, g.lon);
          if (prev >= 0) {
            const d = dist(prevP, [g.lat, g.lon]);
            A.push(prev); B.push(i); C.push(d * poids); L.push(d); S.push(sac);
          }
          prev = i; prevP = [g.lat, g.lon];
        }
        n++;
      }
      console.log(`Sentiers ${bb} : ${n} chemins (total ${lat.length} points)`);
      await sleep(3000);
    }
  }
  // Liste d'adjacence compacte.
  const N = lat.length, E = A.length;
  const deg = new Int32Array(N + 1);
  for (let e = 0; e < E; e++) { deg[A[e] + 1]++; deg[B[e] + 1]++; }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const pos = deg.slice();
  const voisin = new Int32Array(2 * E), cout = new Float32Array(2 * E), longu = new Float32Array(2 * E), sacs = new Uint8Array(2 * E);
  for (let e = 0; e < E; e++) {
    let k = pos[A[e]]++; voisin[k] = B[e]; cout[k] = C[e]; longu[k] = L[e]; sacs[k] = S[e];
    k = pos[B[e]]++; voisin[k] = A[e]; cout[k] = C[e]; longu[k] = L[e]; sacs[k] = S[e];
  }
  const gl = grille(lat.map((la, i) => ({ lat: la, lon: lon[i], i })), 0.005);
  const D = new Float64Array(N).fill(Infinity), Lg = new Float64Array(N), P = new Int32Array(N).fill(-1), Sx = new Uint8Array(N);

  return {
    n: N,
    plusProche(p, rayon) {
      let best = -1, bd = Infinity;
      for (const e of gl.proches(p, rayon)) { const d = dist(p, [e.lat, e.lon]); if (d < bd) { bd = d; best = e.i; } }
      return best;
    },
    // Dijkstra depuis la destination jusqu'au premier parking à plus de minLong mètres.
    versDepart(source, departs, minLong, maxLong) {
      const touches = [source];
      D[source] = 0; Lg[source] = 0; P[source] = -1; Sx[source] = 0;
      const tas = new Tas(); tas.push(source, 0);
      let trouve = -1;
      while (tas.size) {
        const u = tas.pop();
        if (departs.has(u)) { if (Lg[u] >= minLong) trouve = u; break; } // parking trop près : pas une rando
        if (Lg[u] > maxLong) continue;
        for (let k = deg[u]; k < deg[u + 1]; k++) {
          const v = voisin[k]; const nd = D[u] + cout[k];
          if (nd < D[v]) {
            if (D[v] === Infinity) touches.push(v);
            D[v] = nd; Lg[v] = Lg[u] + longu[k]; P[v] = u; Sx[v] = Math.max(Sx[u], sacs[k]);
            tas.push(v, nd);
          }
        }
      }
      let res = null;
      if (trouve >= 0) {
        const pts = [];
        for (let v = trouve; v >= 0; v = P[v]) pts.push([lat[v], lon[v]]);
        res = { depart: trouve, points: pts, sac: Sx[trouve] };
      }
      for (const v of touches) { D[v] = Infinity; P[v] = -1; Sx[v] = 0; }
      return res;
    },
  };
}

// Zones protégées : chargées UNE fois pour toute la région (contours), puis test « point dans le polygone »
// en local. (Avant : une requête Overpass par destination, ce qui saturait les serveurs et faisait
// dépasser le temps maximum de GitHub.)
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
let zonesProtegees = null;
async function chargerZonesProtegees() {
  if (zonesProtegees) return zonesProtegees;
  zonesProtegees = [];
  try {
    const els = await overpass(`[out:json][timeout:300];(
      relation["boundary"~"^(protected_area|national_park)$"](${BB});
      way["boundary"~"^(protected_area|national_park)$"](${BB});
      relation["leisure"="nature_reserve"](${BB});
      way["leisure"="nature_reserve"](${BB});
    );out geom;`);
    for (const e of els) {
      const t = e.tags ?? {};
      const nom = t.name ?? 'zone protégée';
      // Extrait local : une zone coupée au bord peut avoir des points manquants (null) ou des morceaux vides
      const pts = (geo) => (geo ?? []).filter((g) => g && g.lat != null).map((g) => [g.lat, g.lon]);
      const morceaux = (
        e.type === 'way'
          ? [pts(e.geometry)]
          : (e.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => pts(m.geometry))
      ).filter((m) => m.length >= 2);
      let rings = [];
      try {
        rings = anneaux(morceaux);
      } catch {
        continue;
      }
      if (!rings.length) continue;
      const strict = t.protect_class === '1' || t.protect_class === '1a' || /intégrale/i.test(nom);
      const reserve = t.leisure === 'nature_reserve' || /réserve naturelle/i.test(nom);
      zonesProtegees.push({ nom, strict, reserve, rings });
    }
  } catch (e) {
    console.warn(`Zones protégées indisponibles : ${e.message}`);
  }
  console.log(`${zonesProtegees.length} zones protégées chargées`);
  return zonesProtegees;
}

// Zone protégée autour d'un point : réserve intégrale ou réserve naturelle = bivouac à exclure.
async function protection(la, lo) {
  const zones = (await chargerZonesProtegees()).filter((z) => z.rings.some((r) => dansAnneau([la, lo], r)));
  let res = null;
  for (const z of zones) {
    if (z.strict) return { interdit: true, nom: z.nom };
    if (z.reserve) res = { interdit: false, nom: z.nom };
    else if (!res) res = { interdit: false, nom: z.nom };
  }
  return res;
}

// Garde-fou : on s'arrête proprement avant la limite de GitHub et on écrit ce qui est prêt.
const DEBUT = Date.now();
const DUREE_MAX = Number(process.env.DUREE_MAX_MIN ?? 230) * 60000;
const MAX_ABSOLU = 230 * 60000; // GitHub coupe à 5 h : on garde de la marge pour enregistrer
let debutTravail = null; // fin des téléchargements : chaque tranche travaille au moins 20 min
const tempsDepasse = () => {
  const limite = Math.min(MAX_ABSOLU, Math.max(DUREE_MAX, debutTravail ? debutTravail - DEBUT + 20 * 60000 : DUREE_MAX));
  return Date.now() - DEBUT > limite;
};

const pos = (e) => (e.center ? { ...e, lat: e.center.lat, lon: e.center.lon } : e);

async function main() {
  console.log(`Région : ${region.nom} (${BB})`);

  // La zone est découpée en petits carrés pour ne pas saturer le serveur.
  const [s0, w0, n0, e0] = region.bbox;
  const pas = 0.125;
  const parId = new Map();
  for (let la = s0; la < n0 - 1e-9; la += pas) {
    for (let lo = w0; lo < e0 - 1e-9; lo += pas) {
      const bb = [la, lo, Math.min(la + pas, n0), Math.min(lo + pas, e0)].map((x) => x.toFixed(4)).join(',');
      const els = await overpass(`[out:json][timeout:300];relation["type"="route"]["route"~"^(hiking|foot)$"](${bb});out body geom;`);
      for (const el of els) parId.set(el.id, el);
      console.log(`Carré ${bb} : ${els.length} itinéraires (total ${parId.size})`);
      await sleep(3000);
    }
  }
  const routes = [...parId.values()];
  console.log(`${routes.length} itinéraires trouvés`);
  await sleep(5000);

  const pois = (await overpass(`[out:json][timeout:600];(
    node["natural"="peak"]["name"](${BB});
    node["waterway"="waterfall"](${BB});
    nwr["natural"="water"]["name"](${BB});
    nwr["natural"="gorge"](${BB});
    nwr["natural"="valley"]["name"~"[Gg]orges"](${BB});
    node["highway"="bus_stop"](${BB});
    node["railway"~"^(station|halt)$"](${BB});
    node["place"~"^(city|town|village|hamlet|locality)$"]["name"](${BB});
    nwr["tourism"~"^(alpine_hut|wilderness_hut)$"]["name"](${BB});
    nwr["amenity"="parking"]["access"!~"^(private|no|customers)$"](${BB});
    node["mountain_pass"="yes"]["name"](${BB});
    node["natural"="saddle"]["name"](${BB});
    node["tourism"="viewpoint"]["name"](${BB});
    nwr["tourism"="camp_site"](${BB});
    nwr["natural"="tree"]["name"](${BB});
    nwr["natural"="plateau"]["name"](${BB});
    nwr["place"="plateau"]["name"](${BB});
    way["highway"~"^(path|footway)$"]["bridge"]["name"~"[Pp]asserelle"](${BB});
    nwr["man_made"="bridge"]["name"~"[Pp]asserelle"](${BB});
  );out center tags;`)).map(pos);
  await sleep(5000);
  const forets = (await overpass(`[out:json][timeout:600];(way["landuse"="forest"](${BB});way["natural"="wood"](${BB}););out center;`)).map(pos);
  console.log(`${pois.length} points d'intérêt, ${forets.length} forêts`);

  const tag = (e, k, v) => e.tags?.[k] && (v === undefined || v.test(e.tags[k]));
  const gSommets = grille(pois.filter((e) => tag(e, 'natural', /^peak$/)));
  const gCascades = grille(pois.filter((e) => tag(e, 'waterway', /^waterfall$/)));
  const gLacs = grille(pois.filter((e) => tag(e, 'natural', /^water$/) && !tag(e, 'water', /^(river|canal|stream|wastewater|basin)$/)));
  const gGorges = grille(pois.filter((e) => tag(e, 'natural', /^(gorge|valley)$/)));
  const gTransports = grille(pois.filter((e) => tag(e, 'highway', /^bus_stop$/) || tag(e, 'railway')));
  const lieux = pois.filter((e) => tag(e, 'place', /^(city|town|village|hamlet)$/));
  const gForets = grille(forets);

  const vus = new Set();
  const out = [];
  const ecartees = {};
  const ecarter = (raison) => { ecartees[raison] = (ecartees[raison] ?? 0) + 1; };
  // Reprise : si l'import précédent a été arrêté avant la fin, on garde ce qu'il avait déjà calculé
  // et on ne traite que les destinations restantes.
  const fichier = `${process.env.DOSSIER ?? 'assets/data'}/randos-${regionId}.json`;
  const fichierReprise = `${process.env.DOSSIER ?? 'assets/data'}/import-${regionId}-reprise.json`;
  let deja = new Set();
  const anciens = new Map();
  try {
    deja = new Set(JSON.parse(await readFile(fichierReprise, 'utf8')).traitees ?? []);
    for (const r of JSON.parse(await readFile(fichier, 'utf8'))) if (r.id) anciens.set(r.id, r);
    console.log(`Reprise : ${deja.size} destinations déjà traitées, ${anciens.size} randos gardées`);
  } catch {
    deja = new Set();
  }
  const traitees = [];
  let coupe = false;

  // Noms à surveiller (corrections.json) : on affiche ce qu'OSM contient, pour comprendre une absence.
  if (SURVEILLER) {
    const trouves = (await overpass(`[out:json][timeout:120];(nwr["name"~"${CORR.surveiller.join('|')}",i](${BB}););out center tags;`)).map(pos);
    for (const e of trouves) console.log(`[surveillé] ${e.type}/${e.id} @${e.lat},${e.lon} ${JSON.stringify(e.tags)}`);
  }
  debutTravail = Date.now();
  console.log(`Téléchargements OSM terminés en ${Math.round((debutTravail - DEBUT) / 60000)} min`);

  // Écrit le fichier des randos (et l'état de reprise si on s'est arrêté avant la fin).
  const ecrire = async () => {
    // Corrections manuelles (scripts/corrections.json).
    for (const id of CORR.supprimer ?? []) { const i = out.findIndex((r) => r.id === id); if (i >= 0) out.splice(i, 1); }
    for (const r of out) {
      const nouveau = CORR.renommer?.[r.id];
      if (nouveau && !r.nom.startsWith(nouveau)) { const [, depuis] = r.nom.split(' depuis '); r.nom = depuis ? `${nouveau} depuis ${depuis}` : nouveau; }
    }
    out.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    await mkdir(process.env.DOSSIER ?? 'assets/data', { recursive: true });
    await writeFile(fichier, JSON.stringify(out));
    if (coupe) {
      await writeFile(fichierReprise, JSON.stringify({ traitees: [...new Set([...deja, ...traitees])] }));
      console.warn('Import incomplet : la tranche suivante reprendra là où celle-ci s’est arrêtée.');
    } else {
      await rm(fichierReprise, { force: true });
      console.log('Import complet : tout a été traité.');
    }
    const parNiveau = Object.fromEntries(NIVEAUX.map((n) => [n, out.filter((r) => r.niveau === n).length]));
    console.log(`${out.length} randos écrites dans ${fichier}`, parNiveau, 'écartées :', ecartees);
  };

  for (const rel of routes) {
    if (tempsDepasse()) { coupe = true; console.warn(`Temps de la tranche atteint pendant les itinéraires balisés (${out.length} randos).`); break; }
    const t = rel.tags ?? {};
    const nom = t.name ?? t['name:fr'];
    if (!nom) { ecarter('sans nom'); continue; }
    const reseau = t.network ?? '';
    if (/^(iwn|nwn)$/.test(reseau)) { ecarter('GR national'); continue; } // grands GR : traités plus tard, par étapes
    const ways = (rel.members ?? []).filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry.map((g) => [g.lat, g.lon]));
    let line = chainer(ways);
    if (line.length < 2) { ecarter('sans géométrie'); continue; }
    const kmTot = longueur(line) / 1000;
    if (!(kmTot >= 1.5 && kmTot <= 200)) { ecarter('longueur'); continue; }
    const type = kmTot > 32 ? 'trek' : 'journee';
    if (type === 'trek' && reseau !== 'rwn') { ecarter('long hors GRP'); continue; }

    const cle = `${nom.toLowerCase()}|${Math.round(kmTot)}`;
    if (vus.has(cle)) { ecarter('doublon'); continue; }
    vus.add(cle);
    const cleR = `rel|${rel.id}`;
    traitees.push(cleR);
    if (deja.has(cleR)) {
      const ancien = anciens.get(`osm-${rel.id}`);
      if (ancien) out.push(ancien);
      continue;
    }

    const ech = echantillonner(line, Math.max(25, (kmTot * 1000) / 1500));
    const z = await altitudes(ech);
    const dn = z ? denivele(z) : null;
    if (!dn) { console.warn(`Pas d'altitude pour ${nom}`); ecarter('altitude'); continue; }

    const heures = dureeHeures(kmTot, dn.up, dn.down);
    const jours = type === 'trek' ? Math.max(2, Math.round(kmTot / 16)) : undefined;
    const niv = type === 'trek' ? niveauTrek(niveau(heures / jours, dn.up / jours, kmTot / jours), jours, dn.up) : niveau(heures, dn.up, kmTot);

    const proche = (g, r) => ech.some((p) => g.proches(p, r).length > 0);
    const envies = [];
    if (dn.max >= 1200 || dn.up >= 600) envies.push('montagne');
    if (ech.filter((_, i) => i % 4 === 0).filter((p) => gForets.proches(p, 250).length).length >= ech.length / 16) envies.push('foret');
    if (proche(gLacs, 150)) envies.push('lac');
    if (proche(gCascades, 150)) envies.push('cascade');
    if (proche(gSommets, 60)) envies.push('sommet');
    if (proche(gGorges, 200) || /gorges/i.test(nom)) envies.push('gorges');

    const depart = line[0];
    const boucle = dist(line[0], line.at(-1)) < 400;
    let lieu = '';
    let best = Infinity;
    for (const l of lieux) {
      const d = dist(depart, [l.lat, l.lon]);
      if (d < best) { best = d; lieu = l.tags.name; }
    }

    let tol = 8;
    let trace = simplifier(line, tol);
    while (trace.length > 350) trace = simplifier(line, (tol *= 1.6));

    const km = Math.round(kmTot * 10) / 10;
    const ref = t.ref ? ` (${t.ref})` : '';
    out.push({
      id: `osm-${rel.id}`,
      nom: nom + ref,
      lieu: lieu || region.nom,
      region: region.nom,
      type,
      niveau: niv,
      km,
      dPlus: dn.up,
      dMoins: dn.down,
      heures: Math.round(heures * 4) / 4,
      ...(jours ? { jours } : {}),
      boucle,
      envies,
      altMax: dn.max,
      enfants: niv === 'balade' || niv === 'facile',
      transports: gTransports.proches(depart, 500).length > 0,
      description: {
        fr: `${boucle ? 'Boucle' : 'Itinéraire'} balisé de ${String(km).replace('.', ',')} km au départ de ${lieu || 'la région'}, avec ${dn.up} m de montée. Point le plus haut : ${dn.max} m.${t.description ? ' ' + t.description : ''}`,
        en: `Waymarked ${boucle ? 'loop' : 'trail'} of ${km} km starting near ${lieu || 'the area'}, with ${dn.up} m of ascent. Highest point: ${dn.max} m.`,
      },
      source: 'osm',
      ...(/^https?:\/\//.test(t.website ?? t.url ?? '') ? { site: t.website ?? t.url } : {}),
      trace: trace.map((p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]),
    });
    if (out.length % 25 === 0) console.log(`${out.length} randos traitées…`);
  }

  if (coupe) return ecrire();

  // ---------- Randos « destination » : un sommet, un lac, une cascade ou un refuge,
  // rejoint à pied par les sentiers depuis le parking le plus proche (aller-retour). ----------
  const debutSentiers = Date.now();
  const graphe = await chargerSentiers(region.bbox);
  // Si le réseau de sentiers a été long à télécharger, on garantit quand même 20 min de travail.
  if (Date.now() - debutSentiers > 2 * 60000) {
    debutTravail = Date.now();
    console.log(`Sentiers téléchargés en ${Math.round((debutTravail - debutSentiers) / 60000)} min`);
  }
  const snap = (p, rayon) => graphe.plusProche(p, rayon);
  const parkings = pois.filter((e) => tag(e, 'amenity', /^parking$/));
  const estDepart = new Map(); // nœud du graphe -> parking
  for (const pk of parkings) {
    const n = snap([pk.lat, pk.lon], 150);
    if (n >= 0 && !estDepart.has(n)) estDepart.set(n, pk);
  }
  const etiquettes = pois.filter((e) => tag(e, 'place') || tag(e, 'mountain_pass') || tag(e, 'natural', /^saddle$/));
  const gEtiquettes = grille(etiquettes);
  const gCampings = grille(pois.filter((e) => tag(e, 'tourism', /^camp_site$/)));
  console.log(`Sentiers : ${graphe.n} points, ${parkings.length} parkings (${estDepart.size} reliés aux sentiers)`);

  const cibles = [];
  for (const e of pois) {
    const t = e.tags ?? {};
    const nom = t.name;
    if (!nom) continue;
    if (t.natural === 'peak' && Number(t.ele) >= 600) cibles.push({ e, nom, genre: 'sommet', rayon: 120 });
    else if (t.natural === 'water' && !/^(river|canal|stream|wastewater|basin|reservoir)$/.test(t.water ?? '')) cibles.push({ e, nom, genre: 'lac', rayon: 400 });
    else if (t.waterway === 'waterfall') cibles.push({ e, nom, genre: 'cascade', rayon: 150 });
    else if (/^(alpine_hut|wilderness_hut)$/.test(t.tourism ?? '')) cibles.push({ e, nom, genre: 'refuge', rayon: 200 });
    else if (t.tourism === 'viewpoint') cibles.push({ e, nom, genre: 'vue', rayon: 120 });
    else if (t.natural === 'tree') cibles.push({ e, nom, genre: 'arbre', rayon: 350 }); // souvent au milieu d'un champ, vu du sentier
    else if (t.natural === 'plateau' || t.place === 'plateau') cibles.push({ e, nom, genre: 'plateau', rayon: 800 });
    else if (/[Pp]asserelle/.test(nom) && (t.bridge || t.man_made === 'bridge')) cibles.push({ e, nom, genre: 'passerelle', rayon: 150 });
  }
  console.log(`${cibles.length} destinations possibles`);

  const nomsVus = new Set(out.map((r) => r.nom.toLowerCase()));
  let faites = 0;
  for (const c of cibles) {
    if (tempsDepasse()) { coupe = true; console.warn(`Temps maximum atteint : arrêt après ${faites} randos destination (la tranche suivante reprendra ici).`); break; }
    const cle = `${c.genre}|${c.nom.toLowerCase()}`;
    if (nomsVus.has(cle)) continue;
    nomsVus.add(cle);
    traitees.push(cle);
    if (deja.has(cle)) {
      const ancien = anciens.get(`dest-${c.e.type}-${c.e.id}`);
      if (ancien) { out.push(ancien); faites++; }
      continue;
    }
    const vu = SURVEILLER?.test(c.nom);
    if (vu) console.log(`[surveillé] destination ${c.genre} « ${c.nom} » ${c.e.type}/${c.e.id}`);
    const cible = snap([c.e.lat, c.e.lon], c.rayon);
    if (cible < 0) { ecarter('destination loin des sentiers'); if (vu) console.log('[surveillé]  → loin des sentiers'); continue; }
    const chemin = graphe.versDepart(cible, estDepart, 800, 11000);
    if (!chemin) { ecarter('pas de départ adapté'); if (vu) console.log('[surveillé]  → pas de parking entre 800 m et 11 km'); continue; }
    const pk = estDepart.get(chemin.depart);
    const line = chemin.points; // du parking vers la destination
    const kmAller = longueur(line) / 1000;
    const ech = echantillonner(line, Math.max(25, (kmAller * 1000) / 600));
    const z = await altitudes(ech);
    const dn = z ? denivele(z) : null;
    if (!dn) { ecarter('altitude'); continue; }
    const kmTot = kmAller * 2;
    const up = dn.up + dn.down;
    const heures = dureeHeures(kmTot, up, up);

    const altCible = c.genre === 'sommet' ? Number(c.e.tags.ele) || dn.max : dn.max;
    let bivouacPossible = (c.genre === 'lac' || c.genre === 'refuge' || c.genre === 'plateau') && altCible >= 1400 && kmAller >= 2.5;
    let zone = null;
    // Aire de bivouac ou camping aménagé tout près : bivouac possible à cet endroit précis.
    const aire = gCampings.proches([c.e.lat, c.e.lon], 800)[0];
    if (bivouacPossible || aire) {
      zone = await protection(c.e.lat, c.e.lon);
      if (aire) bivouacPossible = kmAller >= 1.5;
      else if (zone?.interdit) bivouacPossible = false;
    }
    const nomAire = aire ? aire.tags?.name ?? (aire.tags?.camp_site === 'basic' || /bivouac/i.test(aire.tags?.description ?? '') ? 'aire de bivouac' : 'aire de camping') : null;
    const type = bivouacPossible ? 'bivouac' : 'journee';
    // Effort : sur une journée, ou par jour pour un bivouac (aller le 1er jour, retour le 2e).
    const effort = type === 'bivouac' ? niveau(heures / 2, up / 2, kmTot / 2) : niveau(heures, up, kmTot);
    const niv = avecTerrain(effort, chemin.sac);

    const proche = (g, r) => ech.some((p) => g.proches(p, r).length > 0);
    const envies = new Set();
    if (dn.max >= 1200 || up >= 600) envies.add('montagne');
    if (ech.filter((p) => gForets.proches(p, 250).length).length >= ech.length / 4) envies.add('foret');
    if (c.genre === 'lac' || proche(gLacs, 150)) envies.add('lac');
    if (c.genre === 'cascade' || proche(gCascades, 150)) envies.add('cascade');
    if (c.genre === 'sommet') envies.add('sommet');
    if (proche(gGorges, 200)) envies.add('gorges');

    const pDepart = line[0];
    const proches = gEtiquettes.proches(pDepart, 1500).sort((a, b) => dist(pDepart, [a.lat, a.lon]) - dist(pDepart, [b.lat, b.lon]));
    const depuis = pk.tags?.name ?? proches[0]?.tags.name;
    let lieu = '';
    let best = Infinity;
    for (const l of lieux) {
      const d = dist(pDepart, [l.lat, l.lon]);
      if (d < best) { best = d; lieu = l.tags.name; }
    }
    let tol = 8;
    let trace = simplifier(line, tol);
    while (trace.length > 300) trace = simplifier(line, (tol *= 1.6));
    const km = Math.round(kmTot * 10) / 10;
    const quoi = { sommet: 'au sommet', lac: 'au lac', cascade: 'à la cascade', refuge: 'au refuge', vue: 'au point de vue', arbre: 'à l’arbre', plateau: 'au plateau', passerelle: 'à la passerelle' }[c.genre];
    const what = { sommet: 'the summit', lac: 'the lake', cascade: 'the waterfall', refuge: 'the hut', vue: 'the viewpoint', arbre: 'the tree', plateau: 'the plateau', passerelle: 'the footbridge' }[c.genre];
    out.push({
      id: `dest-${c.e.type}-${c.e.id}`,
      nom: depuis ? `${c.nom} depuis ${depuis}` : c.nom,
      lieu: lieu || region.nom,
      region: region.nom,
      type,
      niveau: niv,
      ...(chemin.sac ? { terrain: chemin.sac } : {}),
      ...(effort !== niv ? { effort } : {}),
      km,
      dPlus: up,
      dMoins: up,
      heures: Math.round(heures * 4) / 4,
      ...(type === 'bivouac' ? { jours: 2 } : {}),
      boucle: false,
      allerRetour: true,
      envies: [...envies],
      altMax: Math.max(dn.max, altCible),
      ...(aire && bivouacPossible ? { bivouac: true } : zone?.interdit ? { bivouac: false } : {}),
      enfants: niv === 'balade' || niv === 'facile',
      transports: gTransports.proches(pDepart, 500).length > 0,
      description: {
        fr: `${aire && bivouacPossible ? `Bivouac possible uniquement sur l’emplacement prévu (${nomAire})${zone?.interdit ? ` (le reste du site est en ${zone.nom})` : ''}. ` : zone?.interdit ? `Bivouac interdit : ${zone.nom}. ` : ''}Aller-retour de ${String(km).replace('.', ',')} km par les sentiers jusqu’${quoi} (${c.nom}), au départ ${depuis ? `de ${depuis}` : 'du parking le plus proche'}. ${up} m de montée au total.${type === 'bivouac' ? ` Idée de bivouac${zone?.nom ? ` (${zone.nom})` : ''} : vérifie la réglementation locale avant de planter la tente.` : ''}`,
        en: `Out-and-back of ${km} km on trails to ${what} (${c.nom}), starting ${depuis ? `from ${depuis}` : 'from the nearest car park'}. ${up} m of ascent in total.${type === 'bivouac' ? ' Bivouac idea: check local rules (nature reserves, parks) before pitching your tent.' : ''}`,
      },
      source: 'osm',
      ...(/^https?:\/\//.test(c.e.tags.website ?? '') ? { site: c.e.tags.website } : {}),
      trace: trace.map((p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]),
    });
    faites++;
    if (faites % 50 === 0) console.log(`${faites} randos destination…`);
  }

  await ecrire();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
