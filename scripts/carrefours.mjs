// Carrefours et panneaux le long de chaque rando d'une zone, pour le « pas à pas » de l'app.
// Usage : node scripts/carrefours.mjs <zone>      Données © contributeurs OpenStreetMap (ODbL).
//
// r.carrefours = [{ k, v, pn?, pa?, d? }] triés par km :
//   k  : km où on arrive au carrefour (même échelle que r.etapes)
//   v  : 'g' / 'd' (prendre à gauche / à droite), 'fg' / 'fd' (à la fourche, à gauche / à droite),
//        'td' (tout droit alors qu'un autre chemin part presque dans le même sens), 'p' (panneau seul, sans carrefour)
//   pn : nom du panneau (poteau OSM information=guidepost), pa : son altitude
//   d  : destination écrite sur le panneau pour le chemin à prendre (relations destination_sign, rares)
// Règle : on n'écrit RIEN quand ce n'est pas sûr (tracé loin du nœud, chemins trop proches en angle, demi-tour…).
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const DOSSIER = process.env.DOSSIER ?? 'data';
const ESSAI = process.env.ESSAI === '1'; // n'écrit pas le fichier, affiche des exemples
const fichier = `${DOSSIER}/randos-${zone}.json`;
const regions = JSON.parse(await readFile('regions.json', 'utf8'));
const region = regions[zone];
if (!region) throw new Error(`Zone inconnue : ${zone}`);
const [s, o, n, e] = region.bbox;
const BB = `${s - 0.05},${o - 0.05},${n + 0.05},${e + 0.05}`;

const UA = 'Trekora-import/0.1 (+https://github.com/Airseg/Trekora-data)';
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function overpass(query) {
  for (let essai = 0; essai < (process.env.OVERPASS_URL ? 4 : 20); essai++) {
    const url = OVERPASS[essai % OVERPASS.length];
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) });
      const texte = await res.text();
      if (res.ok && texte.trimStart().startsWith('{')) return JSON.parse(texte).elements;
      console.warn(`Overpass ${url} : HTTP ${res.status} ${texte.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200)}`);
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
/** Cap de a vers b en degrés (0 = nord, 90 = est). */
function cap(a, b) {
  const dx = (b[1] - a[1]) * Math.cos(rad(a[0])), dy = b[0] - a[0];
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
/** Angle signé de c1 vers c2, dans ]-180, 180] (positif = vers la droite). */
const virage = (c1, c2) => { let x = (c2 - c1) % 360; if (x > 180) x -= 360; if (x <= -180) x += 360; return x; };
// Projection d'un point sur un segment : distance et position (0..1)
function projSegment(p, a, b) {
  const k = Math.cos(rad(p[0]));
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return { d: dist(p, [ay + t * dy, (ax + t * dx) / k]), t };
}

// --- 1. Réseau de chemins et de routes de la zone (avec les nœuds, pour trouver les vrais croisements) ---
const HW = '^(path|footway|track|bridleway|steps|cycleway|pedestrian|living_street|residential|unclassified|tertiary|secondary|primary|trunk|service|road|via_ferrata)$';
// Par tuiles (3 × 3) : une seule requête pour toute la zone dépasse la mémoire permise par le serveur (HTTP 504).
// Les voies à cheval sur deux tuiles reviennent deux fois : on dédoublonne par identifiant.
const els = [];
const vusEls = new Set();
const T = 3;
const [bs, bo, bn, be] = BB.split(',').map(Number);
for (let a = 0; a < T; a++) {
  for (let b = 0; b < T; b++) {
    const ts = bs + ((bn - bs) * a) / T, tn = bs + ((bn - bs) * (a + 1)) / T;
    const to = bo + ((be - bo) * b) / T, te = bo + ((be - bo) * (b + 1)) / T;
    const bb = `${ts},${to},${tn},${te}`;
    const morceau = await overpass(`[out:json][timeout:900][maxsize:1073741824];
way["highway"~"${HW}"](${bb})->.w;
.w out body qt;
node(w.w)->.n;
.n out skel qt;
node["information"="guidepost"](${bb});out body qt;
relation["type"="destination_sign"](${bb});out body qt;`);
    let nouveaux = 0;
    for (const x of morceau) {
      const k = `${x.type}${x.id}${x.tags ? 't' : ''}`;
      if (vusEls.has(k)) continue;
      vusEls.add(k); els.push(x); nouveaux++;
    }
    console.log(`Tuile ${a * T + b + 1}/${T * T} : ${nouveaux} éléments`);
  }
}
vusEls.clear();
const noeuds = new Map(); // id -> [lat, lon]
const voies = [];
const poteaux = new Map(); // id -> tags
const panneaux = []; // relations destination_sign
for (const x of els) {
  if (x.type === 'node') {
    if (x.lat != null) noeuds.set(x.id, [x.lat, x.lon]);
    if (x.tags?.information === 'guidepost') poteaux.set(x.id, x.tags);
  } else if (x.type === 'way') voies.push(x);
  else if (x.type === 'relation') panneaux.push(x);
}
els.length = 0;
console.log(`${voies.length} chemins et routes, ${noeuds.size} nœuds, ${poteaux.size} poteaux, ${panneaux.length} panneaux de direction`);

// Nombre de branches par nœud (bout de voie = 1, milieu = 2) : un carrefour en a au moins 3.
const branchesNb = new Map();
for (const w of voies) {
  const nd = w.nodes;
  for (let i = 0; i < nd.length; i++) {
    const ferme = nd[0] === nd[nd.length - 1] && (i === 0 || i === nd.length - 1);
    branchesNb.set(nd[i], (branchesNb.get(nd[i]) ?? 0) + (ferme ? 1 : i === 0 || i === nd.length - 1 ? 1 : 2));
  }
}
// Cap d'une branche : point à ~25 m le long de la voie (les premiers mètres d'un chemin trompent souvent)
function capBranche(nd, i, sens) {
  const p0 = noeuds.get(nd[i]);
  let prec = p0, fait = 0;
  for (let j = i + sens; j >= 0 && j < nd.length; j += sens) {
    const q = noeuds.get(nd[j]);
    if (!q) return null;
    const l = dist(prec, q);
    if (fait + l >= 25) {
      const f = (25 - fait) / l;
      return cap(p0, [prec[0] + (q[0] - prec[0]) * f, prec[1] + (q[1] - prec[1]) * f]);
    }
    fait += l; prec = q;
  }
  return fait >= 5 ? cap(p0, prec) : null; // voie très courte : son bout
}
const CELL = 0.005;
const cle = (p) => `${Math.floor(p[0] / CELL)}:${Math.floor(p[1] / CELL)}`;
const carrefours = new Map(); // nœud -> { id, p, branches: [{ way, c, hw }] }
const grille = new Map();
for (const w of voies) {
  const nd = w.nodes;
  const hw = w.tags?.highway, service = w.tags?.service;
  const mineure = hw === 'service' && /^(driveway|parking_aisle|drive-through)$/.test(service ?? '');
  for (let i = 0; i < nd.length; i++) {
    if ((branchesNb.get(nd[i]) ?? 0) < 3) continue;
    const p = noeuds.get(nd[i]);
    if (!p) continue;
    let c = carrefours.get(nd[i]);
    if (!c) {
      c = { id: nd[i], p, branches: [] };
      carrefours.set(nd[i], c);
      const k = cle(p);
      if (!grille.has(k)) grille.set(k, []);
      grille.get(k).push(c);
    }
    for (const sens of [-1, 1]) {
      const j = i + sens;
      if (j < 0 || j >= nd.length) continue;
      const cb = capBranche(nd, i, sens);
      if (cb !== null) c.branches.push({ way: w.id, c: cb, mineure });
    }
  }
}
console.log(`${carrefours.size} carrefours dans la zone`);
branchesNb.clear();

// Poteaux (grille) et destinations écrites dessus, par chemin
const grilleP = new Map();
for (const [id, tg] of poteaux) {
  const p = noeuds.get(id);
  if (!p) continue;
  const k = cle(p);
  if (!grilleP.has(k)) grilleP.set(k, []);
  const ele = Number(String(tg.ele ?? '').replace(',', '.'));
  grilleP.get(k).push({ id, p, nom: tg.name?.trim() || undefined, alt: Number.isFinite(ele) && ele > 0 ? Math.round(ele) : undefined });
}
const destinations = new Map(); // `${poteau}:${way}` -> texte
for (const rel of panneaux) {
  const dest = (rel.tags?.destination ?? '').split(';')[0].trim();
  if (!dest) continue;
  const poteau = rel.members?.find((m) => m.type === 'node' && /^(sign|guidepost)$/.test(m.role))?.ref;
  const vers = rel.members?.find((m) => m.type === 'way' && m.role === 'to')?.ref;
  if (poteau && vers) destinations.set(`${poteau}:${vers}`, dest.slice(0, 60));
}
const autour = (g, p) => {
  const i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL);
  const out = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(...(g.get(`${i + a}:${j + b}`) ?? []));
  return out;
};

// --- 2. Pour chaque rando : carrefours traversés et consigne quand elle est sûre ---
const PRES = 15; // m : le tracé doit passer sur le carrefour
const PRES_POTEAU = 25; // m
const ANGLE_OK = 40; // ° : écart toléré entre le tracé et la branche choisie
const MAX = 40;
const randos = JSON.parse(await readFile(fichier, 'utf8'));
const stats = { randos: 0, total: 0, ecartes: 0, g: 0, d: 0, fg: 0, fd: 0, td: 0, p: 0, poteaux: 0, dest: 0 };
const exemples = [];
for (const r of randos) {
  const t = r.trace ?? [];
  delete r.carrefours;
  if (t.length < 2) continue;
  const cumul = [0];
  for (let i = 1; i < t.length; i++) cumul.push(cumul[i - 1] + dist(t[i - 1], t[i]));
  const long = cumul.at(-1) || 1;
  const kmAller = r.km ? (r.allerRetour ? r.km / 2 : r.km) : long / 1000;
  const echelle = kmAller / (long / 1000);
  // Point du tracé à la distance s (m)
  const pointA = (sv) => {
    sv = Math.max(0, Math.min(long, sv));
    let i = 1;
    while (i < cumul.length - 1 && cumul[i] < sv) i++;
    const l = cumul[i] - cumul[i - 1] || 1, f = (sv - cumul[i - 1]) / l;
    return [t[i - 1][0] + (t[i][0] - t[i - 1][0]) * f, t[i - 1][1] + (t[i][1] - t[i - 1][1]) * f];
  };
  // Passages : carrefours et poteaux à moins de PRES m du tracé, avec la distance parcourue
  const passages = [];
  const vus = new Map(); // id -> dernières distances (une boucle peut repasser au même endroit)
  const noter = (genre, x, sv) => {
    const k = `${genre}${x.id}`;
    const deja = vus.get(k) ?? [];
    if (deja.some((d0) => Math.abs(d0 - sv) < 300)) return;
    deja.push(sv); vus.set(k, deja);
    passages.push({ genre, x, s: sv });
  };
  for (let i = 0; i < t.length - 1; i++) {
    for (const c of autour(grille, t[i])) {
      const pr = projSegment(c.p, t[i], t[i + 1]);
      if (pr.d <= PRES) noter('c', c, cumul[i] + pr.t * (cumul[i + 1] - cumul[i]));
    }
    for (const q of autour(grilleP, t[i])) {
      const pr = projSegment(q.p, t[i], t[i + 1]);
      if (pr.d <= PRES_POTEAU) noter('p', q, cumul[i] + pr.t * (cumul[i + 1] - cumul[i]));
    }
  }
  passages.sort((a, b) => a.s - b.s);
  const poteauxPres = passages.filter((x) => x.genre === 'p');
  const liste = [];
  const poteauxPris = new Set();
  for (const { genre, x: c, s: sv } of passages) {
    if (genre !== 'c') continue;
    if (sv < 30 || sv > long - 30) continue; // départ / arrivée : pas de consigne
    const cIn = cap(pointA(sv - 50), c.p); // sens d'arrivée
    const cOut = cap(c.p, pointA(sv + 50)); // sens de départ
    const inv = (cIn + 180) % 360;
    // Branche d'arrivée et branche de départ : celles qui collent au tracé
    const tri = (cible) => c.branches.map((b) => ({ b, e: Math.abs(virage(cible, b.c)) })).sort((a, b) => a.e - b.e);
    const arr = tri(inv), dep = tri(cOut);
    const bIn = arr[0], bOut = dep.find((x) => x.b !== bIn.b);
    if (!bIn || !bOut || bIn.e > ANGLE_OK || bOut.e > ANGLE_OK) { stats.ecartes++; continue; }
    // Deux branches presque dans le sens du tracé : impossible de savoir laquelle il prend
    const bOut2 = dep.find((x) => x.b !== bIn.b && x.b !== bOut.b);
    if (bOut2 && bOut2.e - bOut.e < 15) { stats.ecartes++; continue; }
    const autres = c.branches.filter((b) => b !== bIn.b && b !== bOut.b && !b.mineure && Math.abs(virage(bIn.b.c, b.c)) > 20);
    if (!autres.length) continue; // le chemin continue sans vrai choix
    const base = (bIn.b.c + 180) % 360; // tout droit
    const a = virage(base, bOut.b.c);
    const alt = autres.map((b) => virage(base, b.c));
    if (Math.abs(a) > 150) { stats.ecartes++; continue; } // quasi demi-tour : trop incertain
    if (alt.some((x) => Math.abs(x - a) < 25)) { stats.ecartes++; continue; } // autre chemin trop proche
    let v;
    if (Math.abs(a) <= 25) {
      // Tout droit : utile seulement si un autre chemin part presque dans le même sens
      if (!alt.some((x) => Math.abs(x) <= 60)) continue;
      v = 'td';
    } else {
      const cote = a > 0 ? 'd' : 'g';
      const enFace = alt.some((x) => Math.abs(x) <= 25);
      const opposeProche = alt.some((x) => Math.sign(x) !== Math.sign(a) && Math.abs(x) <= 70);
      v = !enFace && Math.abs(a) <= 70 && opposeProche ? `f${cote}` : cote;
    }
    const item = { k: Math.round((sv / 1000) * echelle * 100) / 100, v };
    // Poteau au carrefour : son nom, son altitude et, si connue, la destination du chemin à prendre
    const pot = poteauxPres.filter((q) => Math.abs(q.s - sv) < 40 && dist(q.x.p, c.p) < 30).sort((p1, p2) => dist(p1.x.p, c.p) - dist(p2.x.p, c.p))[0];
    if (pot) {
      poteauxPris.add(pot);
      if (pot.x.nom) item.pn = pot.x.nom;
      if (pot.x.alt) item.pa = pot.x.alt;
      const dst = destinations.get(`${pot.x.id}:${bOut.b.way}`);
      if (dst) { item.d = dst; stats.dest++; }
      stats.poteaux++;
    }
    liste.push(item);
  }
  // Poteaux nommés hors carrefour : un repère pour se rassurer
  for (const q of poteauxPres) {
    if (poteauxPris.has(q) || !(q.x.nom || q.x.alt)) continue;
    if (liste.some((x) => Math.abs(x.k - (q.s / 1000) * echelle) < 0.05 && (x.pn || x.pa))) continue;
    const item = { k: Math.round((q.s / 1000) * echelle * 100) / 100, v: 'p' };
    if (q.x.nom) item.pn = q.x.nom;
    if (q.x.alt) item.pa = q.x.alt;
    liste.push(item);
  }
  liste.sort((a, b) => a.k - b.k);
  // Deux consignes à moins de 20 m : carrefour en plusieurs nœuds, trop confus
  const propres = liste.filter((x, i) => x.v === 'p' || !liste.some((y, j) => j !== i && y.v !== 'p' && Math.abs(y.k - x.k) < 0.02 * echelle));
  let garde = propres;
  if (garde.length > MAX) {
    const rang = (x) => (x.pn || x.d ? 0 : 2) + (x.v === 'td' || x.v === 'p' ? 1 : 0);
    garde = [...garde].sort((a, b) => rang(a) - rang(b)).slice(0, MAX).sort((a, b) => a.k - b.k);
  }
  if (garde.length) {
    r.carrefours = garde;
    stats.randos++; stats.total += garde.length;
    for (const x of garde) stats[x.v]++;
    if (exemples.length < 6 && garde.length >= 4) exemples.push({ nom: r.nom, km: r.km, carrefours: garde });
  }
}
console.log(`${stats.randos} randos sur ${randos.length} ont des carrefours (${stats.total} au total, ${stats.ecartes} carrefours écartés car incertains)`);
console.log(`Gauche ${stats.g}, droite ${stats.d}, fourche ${stats.fg + stats.fd}, tout droit ${stats.td}, panneaux seuls ${stats.p}, poteaux aux carrefours ${stats.poteaux}, destinations ${stats.dest}`);
for (const x of exemples) console.log(JSON.stringify(x));
if (!ESSAI) await writeFile(fichier, JSON.stringify(randos));
