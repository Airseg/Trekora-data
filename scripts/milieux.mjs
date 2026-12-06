// Où on marche, et ce qu'on voit : pour chaque rando d'une zone,
//  - r.milieux : part du chemin en forêt, alpage, prairie, rochers, glacier, campagne, village [{t, part}] ;
//  - r.vues : ce qu'on voit sans y aller (montagnes plus hautes au loin, lac en contrebas, glacier, panorama) ;
//  - envie « ruisseau » si le chemin longe ou traverse un ruisseau ou une rivière (≤ 30 m).
// Usage : node scripts/milieux.mjs <zone>      Données © contributeurs OpenStreetMap (ODbL).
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
const BB_LOIN = `${s - 0.15},${o - 0.2},${n + 0.15},${e + 0.2}`; // sommets et glaciers visibles depuis la zone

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

// ---------- Polygones d'occupation du sol (ways fermés + contours extérieurs des multipolygones) ----------
const CELL = 0.02;
function indexPolygones(elements) {
  const polys = [];
  const ajouter = (geom) => {
    if (!geom || geom.length < 4) return;
    const pts = geom.map((g) => [g.lat, g.lon]);
    let a = 90, b = 180, c = -90, d = -180;
    for (const [la, lo] of pts) { a = Math.min(a, la); c = Math.max(c, la); b = Math.min(b, lo); d = Math.max(d, lo); }
    polys.push({ pts, bb: [a, b, c, d] });
  };
  for (const x of elements) {
    if (x.type === 'way') ajouter(x.geometry);
    else if (x.type === 'relation') for (const m of x.members ?? []) if (m.role === 'outer') ajouter(m.geometry);
  }
  const g = new Map();
  polys.forEach((p, i) => {
    for (let la = Math.floor(p.bb[0] / CELL); la <= Math.floor(p.bb[2] / CELL); la++)
      for (let lo = Math.floor(p.bb[1] / CELL); lo <= Math.floor(p.bb[3] / CELL); lo++) {
        const k = `${la}:${lo}`;
        if (!g.has(k)) g.set(k, []);
        g.get(k).push(i);
      }
  });
  const dedans = (p) => {
    for (const i of g.get(`${Math.floor(p[0] / CELL)}:${Math.floor(p[1] / CELL)}`) ?? []) {
      const { pts, bb } = polys[i];
      if (p[0] < bb[0] || p[0] > bb[2] || p[1] < bb[1] || p[1] > bb[3]) continue;
      let c = false;
      for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
        const [ya, xa] = pts[a], [yb, xb] = pts[b];
        if (ya > p[0] !== yb > p[0] && p[1] < ((xb - xa) * (p[0] - ya)) / (yb - ya) + xa) c = !c;
      }
      if (c) return true;
    }
    return false;
  };
  // Distance (m) au polygone le plus proche dans un rayon donné (bords approximés par les sommets)
  const plusProche = (p, rayon) => {
    const r = Math.ceil(rayon / 111000 / CELL);
    let best = Infinity;
    const vus = new Set();
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++)
      for (const i of g.get(`${Math.floor(p[0] / CELL) + a}:${Math.floor(p[1] / CELL) + b}`) ?? []) {
        if (vus.has(i)) continue;
        vus.add(i);
        for (const q of polys[i].pts) best = Math.min(best, dist(p, q));
      }
    return best;
  };
  return { dedans, plusProche, nb: polys.length };
}

const req = (filtres, bb = BB) => `[out:json][timeout:900];(${filtres.map((f) => `way${f}(${bb});relation${f}["type"="multipolygon"](${bb});`).join('')});out geom qt;`;
console.log('Téléchargement de l’occupation du sol…');
const foret = indexPolygones(await overpass(req(['["landuse"="forest"]', '["natural"="wood"]'])));
const ouvert = indexPolygones(await overpass(req(['["natural"~"^(grassland|heath|scrub|fell)$"]', '["landuse"~"^(meadow|grass)$"]'])));
const rochers = indexPolygones(await overpass(req(['["natural"~"^(bare_rock|scree|shingle)$"]'])));
const glacier = indexPolygones(await overpass(req(['["natural"="glacier"]'], BB_LOIN)));
const campagne = indexPolygones(await overpass(req(['["landuse"~"^(farmland|orchard|vineyard|farmyard)$"]'])));
const village = indexPolygones(await overpass(req(['["landuse"~"^(residential|retail|commercial)$"]'])));
const lacs = indexPolygones(await overpass(req(['["natural"="water"]["water"~"^(lake|reservoir|pond)$"]', '["natural"="water"]["name"~"^(Lac|Étang|Etang|Lago|Retenue)"]'])));
console.log(`forêt ${foret.nb}, ouvert ${ouvert.nb}, rochers ${rochers.nb}, glacier ${glacier.nb}, campagne ${campagne.nb}, village ${village.nb}, lacs ${lacs.nb}`);

// Ruisseaux et rivières (lignes), sommets (points avec altitude), points de vue
const eaux = (await overpass(`[out:json][timeout:600];way["waterway"~"^(stream|river)$"](${BB});out geom qt;`)).map((w) => w.geometry.map((g) => [g.lat, g.lon]));
const gEau = new Map();
eaux.forEach((l, i) => {
  for (const p of l) {
    const k = `${Math.floor(p[0] / 0.005)}:${Math.floor(p[1] / 0.005)}`;
    if (!gEau.has(k)) gEau.set(k, new Set());
    gEau.get(k).add(i);
  }
});
const pres = (p, m) => {
  const i0 = Math.floor(p[0] / 0.005), j0 = Math.floor(p[1] / 0.005);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
    for (const i of gEau.get(`${i0 + a}:${j0 + b}`) ?? []) {
      const l = eaux[i];
      for (let k = 0; k + 1 < l.length; k++) if (distSegment(p, l[k], l[k + 1]) <= m) return true;
    }
  return false;
};
const sommets = (await overpass(`[out:json][timeout:600];node["natural"="peak"]["ele"](${BB_LOIN});out;`))
  .map((x) => ({ p: [x.lat, x.lon], ele: parseFloat(String(x.tags.ele).replace(',', '.')) }))
  .filter((x) => Number.isFinite(x.ele));
const gSommets = new Map();
for (const pk of sommets) {
  const k = `${Math.floor(pk.p[0] / 0.1)}:${Math.floor(pk.p[1] / 0.1)}`;
  if (!gSommets.has(k)) gSommets.set(k, []);
  gSommets.get(k).push(pk);
}
const sommetsAutour = (p) => {
  const out = [];
  const i0 = Math.floor(p[0] / 0.1), j0 = Math.floor(p[1] / 0.1);
  for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) out.push(...(gSommets.get(`${i0 + a}:${j0 + b}`) ?? []));
  return out;
};
const pointsDeVue = (await overpass(`[out:json][timeout:600];node["tourism"="viewpoint"](${BB});out;`)).map((x) => [x.lat, x.lon]);
console.log(`${eaux.length} cours d'eau, ${sommets.length} sommets, ${pointsDeVue.length} points de vue`);

// ---------- Points réguliers le long du tracé (tous les ~100 m) ----------
function echantillon(t, pas = 100) {
  const out = [];
  let reste = 0;
  for (let i = 0; i + 1 < t.length; i++) {
    const d = dist(t[i], t[i + 1]);
    let x = reste;
    while (x < d) {
      const f = x / d;
      out.push({ p: [t[i][0] + (t[i + 1][0] - t[i][0]) * f, t[i][1] + (t[i + 1][1] - t[i][1]) * f] });
      x += pas;
    }
    reste = x - d;
  }
  return out.length ? out : t.slice(0, 1).map((p) => ({ p }));
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
let nbRuisseau = 0, nbVues = 0;
for (const r of randos) {
  const t = r.trace ?? [];
  if (t.length < 2) continue;
  const ech = echantillon(t);
  // Altitude de chaque point d'après le profil IGN (80 altitudes de l'aller), sinon inconnue
  const prof = r.profil?.length ? r.profil : null;
  ech.forEach((x, i) => {
    if (!prof) return;
    const f = i / Math.max(1, ech.length - 1);
    const fr = r.allerRetour ? (f <= 0.5 ? f * 2 : (1 - f) * 2) : f; // le profil ne couvre que l'aller
    x.alt = prof[Math.min(prof.length - 1, Math.round(fr * (prof.length - 1)))];
  });

  // Où on marche
  const parts = { foret: 0, alpage: 0, prairie: 0, rochers: 0, glacier: 0, campagne: 0, village: 0 };
  let ouverts = 0, bordEau = 0;
  for (const x of ech) {
    let m = null;
    if (glacier.dedans(x.p)) m = 'glacier';
    else if (rochers.dedans(x.p)) m = 'rochers';
    else if (foret.dedans(x.p)) m = 'foret';
    else if (village.dedans(x.p)) m = 'village';
    else if (ouvert.dedans(x.p)) m = (x.alt ?? 0) >= 1500 ? 'alpage' : 'prairie';
    else if (campagne.dedans(x.p)) m = 'campagne';
    x.m = m;
    if (m) parts[m]++;
    if (m !== 'foret') ouverts++;
    if (pres(x.p, 30)) bordEau++;
  }
  r.milieux = Object.entries(parts)
    .map(([k, v]) => ({ t: k, part: Math.round((v / ech.length) * 100) / 100 }))
    .filter((x) => x.part >= 0.1)
    .sort((a, b) => b.part - a.part);
  if (!r.milieux.length) delete r.milieux;

  // Ruisseau : le chemin passe à moins de 30 m d'un ruisseau ou d'une rivière
  const envies = new Set(r.envies ?? []);
  if (bordEau >= 1) {
    envies.add('ruisseau');
    nbRuisseau++;
  } else envies.delete('ruisseau');
  r.envies = [...envies];

  // Ce qu'on voit : seulement depuis les passages à découvert (pas en forêt)
  const vues = new Set();
  const decouverts = ech.filter((x) => x.m !== 'foret');
  const tests = decouverts.filter((_, i) => i % 5 === 0);
  if (ouverts / ech.length >= 0.15) {
    for (const x of tests) {
      if (x.alt != null && sommetsAutour(x.p).some((pk) => pk.ele >= x.alt + 400 && dist(x.p, pk.p) <= 15000 && dist(x.p, pk.p) >= 1000)) vues.add('montagnes');
      if (glacier.plusProche(x.p, 8000) <= 8000 && !glacier.dedans(x.p)) vues.add('glacier');
      const dl = lacs.plusProche(x.p, 2500);
      if (dl > 200 && dl <= 2500) vues.add('lac');
      if (vues.size >= 3) break;
    }
  }
  if (pointsDeVue.some((v) => ech.some((x) => dist(x.p, v) <= 80))) vues.add('panorama');
  if (vues.size) {
    r.vues = [...vues];
    nbVues++;
  } else delete r.vues;
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${nbRuisseau} randos avec ruisseau, ${nbVues} avec des vues, sur ${randos.length}`);
