// Photos Mapillary (CC BY-SA 4.0) prises SUR le chemin de chaque rando, en complément de la galerie Commons.
// Usage : MAPILLARY_TOKEN=MLY|… node scripts/mapillary.mjs <zone>
// Ajoute r.mapillary = [{ id, auteur, p, date }] (p = position sur le tracé, 0 = départ, 1 = arrivée).
// On ne garde que l'identifiant : les adresses des images Mapillary expirent, l'app les redemande au moment de les afficher.
// Reprise : les randos qui ont déjà mapillaryV === VERSION sont gardées. Écrit « INCOMPLET » si le temps manque.

import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const TOKEN = process.env.MAPILLARY_TOKEN;
if (!TOKEN) {
  console.error('MAPILLARY_TOKEN manquant (secret GitHub).');
  process.exit(1);
}
const API = 'https://graph.mapillary.com/images';
const MAX = Number(process.env.MAPILLARY_MAX ?? 4);
const FIN = Date.now() + Number(process.env.MAPILLARY_MAX_MIN ?? 50) * 60000;
const VERSION = 1; // à augmenter quand les règles de choix changent
const DIST_MAX = 0.025; // km : la photo doit être prise sur le sentier même (pas depuis une route voisine)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * Math.cos((a[0] * Math.PI) / 180));
let refus = 0;

async function images(bbox) {
  const params = new URLSearchParams({
    fields: 'id,computed_geometry,geometry,captured_at,creator,is_pano,camera_type,width,height,quality_score',
    bbox: bbox.map((x) => x.toFixed(6)).join(','),
    limit: '200',
  });
  for (let essai = 0; essai < 5; essai++) {
    try {
      const res = await fetch(`${API}?${params}`, { headers: { Authorization: `OAuth ${TOKEN}` } });
      if (res.ok) {
        refus = 0;
        return (await res.json()).data ?? [];
      }
      const corps = (await res.text()).slice(0, 200);
      console.warn(`Mapillary HTTP ${res.status} ${corps}`);
      if (res.status === 401 || res.status === 403) {
        console.error('Clé Mapillary refusée : vérifier le secret MAPILLARY_TOKEN (Client Token « MLY|… »).');
        process.exit(1);
      }
      if (res.status === 429 || res.status >= 500) refus++;
    } catch (e) {
      console.warn(`Mapillary : ${e.message}`);
    }
    await sleep(4000 * (essai + 1));
  }
  return null;
}

// Découpe le tracé en morceaux d'environ 800 m d'étendue (petites boîtes : l'API limite la surface).
function morceaux(trace) {
  const out = [];
  let debut = 0;
  for (let i = 1; i <= trace.length; i++) {
    if (i === trace.length || km(trace[debut], trace[i]) > 0.8) {
      const seg = trace.slice(debut, Math.min(i + 1, trace.length));
      const lats = seg.map((p) => p[0]), lons = seg.map((p) => p[1]);
      const m = 0.0004; // ~40 m de marge
      out.push([Math.min(...lons) - m, Math.min(...lats) - m, Math.max(...lons) + m, Math.max(...lats) + m]);
      debut = i;
    }
  }
  return out;
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
let faites = 0, avec = 0, restantes = 0;
for (const [i, r] of randos.entries()) {
  if (r.mapillaryV === VERSION) continue;
  if (Date.now() > FIN || refus >= 10) { restantes++; continue; }
  const trace = r.trace;
  if (!trace?.length) { r.mapillary = []; r.mapillaryV = VERSION; continue; }
  const cumul = [0];
  for (let j = 1; j < trace.length; j++) cumul.push(cumul[j - 1] + km(trace[j - 1], trace[j]));
  const total = cumul.at(-1) || 1;

  const vus = new Map();
  let echec = false;
  for (const b of morceaux(trace)) {
    const liste = await images(b);
    if (liste === null) { echec = true; break; }
    for (const im of liste) vus.set(im.id, im);
    await sleep(120);
  }
  if (echec) { restantes++; continue; }

  const cands = [];
  for (const im of vus.values()) {
    if (im.is_pano || /spherical|equirect|fisheye/i.test(im.camera_type ?? '')) continue; // photos 360° : illisibles en vignette
    if (im.width && im.height && im.height > im.width) continue; // paysage = format horizontal
    const date = im.captured_at ? new Date(im.captured_at) : null;
    if (!date || date.getFullYear() < 2015) continue;
    const g = (im.computed_geometry ?? im.geometry)?.coordinates;
    if (!g) continue;
    const c = [g[1], g[0]];
    let best = Infinity, bi = 0;
    for (let j = 0; j < trace.length; j++) {
      const d = km(c, trace[j]);
      if (d < best) { best = d; bi = j; }
    }
    if (best > DIST_MAX) continue;
    const p = Math.round((cumul[bi] / total) * 100) / 100;
    // Plus récent et mieux noté = mieux ; un peu de préférence pour l'été (paysages dégagés)
    const mois = date.getMonth();
    const s = (im.quality_score ?? 0.5) * 2 + (date.getFullYear() - 2015) * 0.1 + (mois >= 5 && mois <= 8 ? 0.5 : 0) - best * 20;
    cands.push({ s, p, c, im, date });
  }

  // Une par portion du chemin, au moins 400 m d'écart entre deux photos et avec les photos Commons déjà là.
  const dejaP = [r.photo ? 0 : null, ...(r.galerie ?? []).map((x) => x.p)].filter((x) => x != null);
  cands.sort((a, b) => b.s - a.s);
  const choisies = [];
  const trop = (x) =>
    choisies.some((y) => Math.abs(y.p - x.p) * total < 0.4 || km(y.c, x.c) < 0.3) ||
    dejaP.some((p) => Math.abs(p - x.p) * total < 0.4) ||
    x.p < 0.03; // pas le parking
  for (let k = 0; k < MAX; k++) {
    const x = cands.find((z) => !choisies.includes(z) && Math.min(MAX - 1, Math.floor(z.p * MAX)) === k && !trop(z));
    if (x) choisies.push(x);
  }
  for (const x of cands) {
    if (choisies.length >= MAX) break;
    if (!choisies.includes(x) && !trop(x)) choisies.push(x);
  }
  choisies.sort((a, b) => a.p - b.p);
  r.mapillary = choisies.map((x) => ({
    id: String(x.im.id),
    auteur: x.im.creator?.username?.slice(0, 60),
    p: x.p,
    date: x.date.toISOString().slice(0, 10),
  }));
  r.mapillaryV = VERSION;
  faites++;
  if (r.mapillary.length) avec++;
  if (faites % 50 === 0) {
    console.log(`${i + 1}/${randos.length} randos vues, ${avec}/${faites} avec des photos Mapillary`);
    await writeFile(fichier, JSON.stringify(randos));
  }
}

await writeFile(fichier, JSON.stringify(randos));
const nb = randos.filter((r) => r.mapillary?.length).length;
const photos = randos.reduce((s, r) => s + (r.mapillary?.length ?? 0), 0);
console.log(`Fini pour ce passage : ${faites} randos traitées. Zone : ${nb}/${randos.length} randos avec Mapillary, ${photos} photos.`);
if (restantes) console.log(`INCOMPLET : ${restantes} randos restent pour le prochain passage.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `incomplet=${restantes ? 'oui' : 'non'}\n`);
