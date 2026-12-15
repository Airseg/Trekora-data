// Galerie de chaque rando : photos libres prises LE LONG du tracé (Wikimedia Commons à moins de 500 m,
// Panoramax pris sur le sentier même), puis triées par tri-images.py qui en garde 10 au plus.
// réparties du départ à l'arrivée, pour voir à quoi ressemble le chemin (lacs, cascades, vues, chalets…).
// Usage : node scripts/galerie.mjs <zone>
// Ajoute r.galerie = [{ url, auteur, licence, page, p }] (p = position sur le tracé, 0 = départ, 1 = arrivée).
// Reprise : les randos qui ont déjà un champ galerie (même vide) sont gardées. Écrit « INCOMPLET » si le temps manque.

import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { pasUnPaysage, photoDouteuse, refusee } from './filtre-photos.mjs';

const zone = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const API = 'https://commons.wikimedia.org/w/api.php';
const UA = 'Trekora-data/1.0 (https://github.com/Airseg/Trekora-data; open data hiking app) node-fetch';
// 14 candidates : le tri par analyse d'image (tri-images.py) en écarte une partie et garde les 10 meilleures
const MAX = Number(process.env.GALERIE_MAX ?? 16);
const FIN = Date.now() + Number(process.env.GALERIE_MAX_MIN ?? 50) * 60000;
const VERSION_GALERIE = 9; // 9 : complète jusqu'à 6 photos avec des photos « Environs » (≤ 12 km) // 7 : jusqu'à 2,5 km du chemin si la photo montre ce qu'on y voit (Romane, 11 déc.)
const _v6 = 6; // 6 (11 déc.) : 500 m max, Panoramax, photo principale vérifiée sur le tracé
const DIST_COMMONS = 2.5; // km entre la photo et le chemin : une vue sur la destination peut être prise un peu à côté
// Seules licences réutilisables dans une app payante (avec mention de l'auteur) ; pas de GFDL ni de licences restreintes.
const LICENCE_OK = /^(CC[ -]BY(?![ -]?(NC|ND))|CC0|Public domain|PD|etalab|No restrictions|FAL|Attribution|Copyrighted free use)/i;
const DIST_ENV = 12; // km : photos « Environs » quand il n'y a rien de plus près
const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'depuis', 'et', 'au', 'aux', 'par', 'en', 'sur', 'boucle', 'tour', 'sentier', 'circuit', 'parking']);
const DIST_PANORAMAX = 0.03; // km : prise sur le sentier même
const PANORAMAX = 'https://api.panoramax.xyz/api/search'; // à augmenter quand les règles de choix changent : les galeries sont refaites
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let refus = 0;
let panoramaxRefus = 0;

const MAUVAIS = /\b(map|carte|plan|logo|blason|coat|panneau|sign|signpost|diagram|sch[ée]ma|profil|topo|gpx|cadastre|int[ée]rieur|interior|vitrail|stained|plaque|portrait|affiche|poster|bus|train|gare|voiture|car|parking|autoroute|route nationale|selfie|insect|macro)\b|\.(svg|png|gif|tif)$/i;
// Ce que les randonneurs aiment voir : petit bonus.
const BEAU = /(lac|lake|cascade|waterfall|chute|gorge|sommet|summit|pic|peak|col|crete|ridge|vue|view|panorama|glacier|refuge|chalet|alpage|for[eê]t|forest|sentier|trail|path|randonn|hiking|belv[eé]d[eè]re|aiguille|mont)/;

const mots = (t) => sansAccent(t).split(/[^a-z0-9]+/).filter((m) => m.length > 3 && !MOTS_VIDES.has(m));
const sansAccent = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const texte = (html) => (html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * Math.cos((a[0] * Math.PI) / 180));

async function chercher(lat, lon, rayon) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'geosearch',
    ggscoord: `${lat}|${lon}`, ggsradius: String(rayon), ggsnamespace: '6', ggslimit: '80',
    prop: 'imageinfo|coordinates|categories',
    cllimit: 'max',
    clshow: '!hidden', iiprop: 'url|size|mime|extmetadata|timestamp', iiurlwidth: '1000',
    iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal', maxlag: '5',
  });
  for (let essai = 0; essai < 6; essai++) {
    try {
      const res = await fetch(`${API}?${params}`, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA } });
      if (res.ok) {
        refus = 0;
        return Object.values((await res.json()).query?.pages ?? {});
      }
      console.warn(`Commons HTTP ${res.status}`);
      if (res.status === 429 || res.status === 503) {
        refus++;
        await sleep(Math.min(Number(res.headers.get('retry-after')) || 30 * (essai + 1), 120) * 1000);
        continue;
      }
    } catch (e) {
      console.warn(`Commons : ${e.message}`);
    }
    await sleep(3000 * (essai + 1));
  }
  return null;
}

// Points régulièrement espacés le long du tracé (en distance), avec leur position 0..1.
function jalons(trace, n) {
  const cumul = [0];
  for (let i = 1; i < trace.length; i++) cumul.push(cumul[i - 1] + km(trace[i - 1], trace[i]));
  const total = cumul.at(-1) || 1;
  const out = [];
  for (let k = 0; k < n; k++) {
    const cible = (total * (k + 0.5)) / n;
    let i = cumul.findIndex((c) => c >= cible);
    if (i < 0) i = trace.length - 1;
    out.push({ pt: trace[i], p: cumul[i] / total });
  }
  return { out, cumul, total };
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
const utilisees = new Map(); // url -> nb de randos qui l'ont déjà (varier entre randos voisines)
for (const r of randos) for (const ph of r.galerie ?? []) utilisees.set(ph.url, (utilisees.get(ph.url) ?? 0) + 1);

let faites = 0, avecPhotos = 0, restantes = 0;
for (const [i, r] of randos.entries()) {
  if (r.galerie && r.galerieV === VERSION_GALERIE) continue;
  if (Date.now() > FIN || refus >= 12) { restantes++; continue; }
  const trace = r.trace;
  if (!trace?.length) { r.galerie = []; r.galerieV = VERSION_GALERIE; continue; }
  // Un point de recherche tous les ~1,5 km (3 à 15) : avant, 3 à 5 points seulement laissaient des trous sur les longues randos
  const { out: pts, cumul, total } = jalons(trace, Math.min(15, Math.max(3, Math.ceil(total_km(trace) / 1.5))));
  const rayon = 2500;
  const vus = new Map();
  let echec = false;
  for (const { pt } of pts) {
    const pages = await chercher(pt[0], pt[1], rayon);
    if (pages === null) { echec = true; break; }
    for (const pg of pages) vus.set(pg.pageid, pg);
    await sleep(400);
  }
  if (echec) { restantes++; continue; }

  // Garde les vraies photos de paysage/sentier proches du tracé.
  const cands = [];
  const construire = (pages, maxDist, env) => { for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!LICENCE_OK.test(ii?.extmetadata?.LicenseShortName?.value ?? '')) continue; // réutilisable commercialement, avec mention de l'auteur
    const c = pg.coordinates?.[0];
    if (!ii || !c || ii.mime !== 'image/jpeg' || MAUVAIS.test(pg.title) || photoDouteuse(pg.title, texte(ii.extmetadata?.Artist?.value), pg.categories)) continue;
    if (Math.max(ii.width, ii.height) < 1000) continue;
    if (pasUnPaysage(pg.title, pg.categories)) continue; // fleurs, objets, gens… : on veut des paysages
    if (ii.height > ii.width * 1.05) continue; // les paysages sont en format horizontal
    if (ii.width > ii.height * 2.3) continue; // photos 360° et panoramas étirés (refusés par Romane)
    const prise = String(ii.extmetadata?.DateTimeOriginal?.value ?? '').match(/(1[89]\d\d|20\d\d)/);
    if (prise && Number(prise[1]) < 1995) continue; // vieilles photos, souvent en noir et blanc
    if (refusee(ii.thumburl ?? ii.url) || refusee(pg.title)) continue;
    const url = ii.thumburl ?? ii.url;
    if (url === r.photo?.url) continue; // déjà la photo principale
    // Point du tracé le plus proche (sur un tracé allégé : 1 point sur 3 suffit)
    let best = Infinity, bi = 0;
    for (let j = 0; j < trace.length; j += 3) {
      const d = km([c.lat, c.lon], trace[j]);
      if (d < best) { best = d; bi = j; }
    }
    if (best > maxDist) continue; // vue depuis le chemin, pas à des kilomètres
    if (cands.some((x) => x.photo.url === url)) continue;
    const titre = sansAccent(pg.title);
    const meta = ii.extmetadata ?? {};
    // Le nom de la destination dans le titre (« Lac de la Veche ») : la photo montre bien ce qu'on va voir
    const nomOk = mots(r.nom.split(' depuis ')[0]).filter((m) => titre.includes(m)).length;
    if (env && !nomOk && !BEAU.test(titre)) continue; // « Environs » : seulement des paysages bien identifiés
    let s = 2 - best * 1.5 + (BEAU.test(titre) ? 1.5 : 0) + Math.min(2, nomOk) * 2 - (env ? 3 : 0);
    s -= (utilisees.get(url) ?? 0) * 0.8;
    cands.push({
      s, p: Math.round((cumul[bi] / total) * 100) / 100, lat: c.lat, lon: c.lon,
      auteurBrut: texte(meta.Artist?.value),
      photo: {
        url,
        auteur: texte(meta.Artist?.value).slice(0, 60) || undefined,
        licence: meta.LicenseShortName?.value,
        page: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(pg.title)}`,
        ...(env ? { env: true } : {}),
      },
    });
  } };
  construire(vus.values(), DIST_COMMONS, false);
  // Pas assez de photos près du chemin : photos des environs (jusqu'à 8 km), marquées env:true → « Environs » dans l'app.
  if (cands.length < 6) {
    const vusEnv = new Map();
    for (const pt of [trace[Math.floor(trace.length / 2)], trace.at(-1)]) {
      const pages = await chercher(pt[0], pt[1], 10000);
      if (pages === null) { echec = true; break; }
      for (const pg of pages) vusEnv.set(pg.pageid, pg);
      await sleep(400);
    }
    if (echec) { restantes++; continue; }
    construire(vusEnv.values(), DIST_ENV, true);
  }
  // Photos Panoramax prises sur le sentier même (à pied) : ce que le randonneur verra vraiment.
  const pan = await panoramax(trace, cumul, total);
  if (pan === null) { restantes++; continue; }
  cands.push(...pan);
  // L'ancienne photo principale n'est gardée que si on sait qu'elle a été prise près du chemin.
  const pp0 = r.photo;
  if (pp0?.coord && !refusee(pp0.url) && distTrace(pp0.coord, trace).d <= DIST_COMMONS) {
    const { d, j } = distTrace(pp0.coord, trace);
    cands.push({ s: 3 - d * 3, p: Math.round((cumul[j] / total) * 100) / 100, lat: pp0.coord[0], lon: pp0.coord[1], photo: pp0 });
  }
  // Photos du lieu lui-même (lieux-commons.mjs, flag lieu:true) : toujours gardées, hors de la sélection par distance.
  const duLieu = [r.photo, ...(r.galerie ?? [])].filter((x) => x?.lieu);
  delete r.photo;
  // Une photo par portion du chemin d'abord, puis les meilleures restantes ; pas deux photos quasi identiques.
  cands.sort((a, b) => b.s - a.s);
  const choisies = [];
  // Pas deux photos du même endroit : au moins 150 m entre deux photos, et 200 m de la photo principale
  // (souvent prise au départ). Une seule photo autour du parking.
  const pp = null;
  const trop = (c) =>
    choisies.some((x) => km([x.lat, x.lon], [c.lat, c.lon]) < 0.15 || Math.abs(x.p - c.p) * total < 0.15) ||
    (pp && km(pp, [c.lat, c.lon]) < 0.2) ||
    (c.p < 0.05 && choisies.some((x) => x.p < 0.05));
  for (let k = 0; k < MAX; k++) {
    const c = cands.find((x) => !choisies.includes(x) && Math.min(MAX - 1, Math.floor(x.p * MAX)) === k && !trop(x));
    if (c) choisies.push(c);
  }
  for (const c of cands) {
    if (choisies.length >= MAX) break;
    if (!choisies.includes(c) && !trop(c)) choisies.push(c);
  }
  const maxEnv = Math.max(0, Math.min(5, 6 - choisies.filter((c) => !c.photo.env).length));
  while (choisies.filter((c) => c.photo.env).length > maxEnv) choisies.splice(choisies.map((c) => !!c.photo.env).lastIndexOf(true), 1);
  for (const x of duLieu) if (!choisies.some((c) => c.photo.url === x.url)) choisies.unshift({ s: 10, p: x.p ?? 0.97, lat: trace.at(-1)[0], lon: trace.at(-1)[1], photo: x });
  choisies.sort((a, b) => a.p - b.p);
  // Photo principale provisoire : la mieux notée (tri-images.py choisit ensuite la plus belle).
  const tete = [...choisies].sort((a, b) => b.s - a.s)[0];
  if (tete) {
    const { coord, ...ph } = tete.photo;
    r.photo = { ...ph, p: tete.p, coord: [Math.round(tete.lat * 1e5) / 1e5, Math.round(tete.lon * 1e5) / 1e5] };
  }
  r.galerie = choisies.filter((c) => c !== tete).map((c) => {
    const { coord, ...ph } = c.photo;
    return { ...ph, p: c.p };
  });
  r.galerieV = VERSION_GALERIE;
  for (const c of choisies) utilisees.set(c.photo.url, (utilisees.get(c.photo.url) ?? 0) + 1);
  faites++;
  if (r.galerie.length) avecPhotos++;
  if (faites % 50 === 0) {
    console.log(`${i + 1}/${randos.length} randos vues, ${avecPhotos}/${faites} avec une galerie`);
    await writeFile(fichier, JSON.stringify(randos));
  }
}

function distTrace(c, trace) {
  let d = Infinity, j = 0;
  for (let k = 0; k < trace.length; k++) {
    const x = km(c, trace[k]);
    if (x < d) { d = x; j = k; }
  }
  return { d, j };
}

// Boîtes d'environ 800 m le long du tracé (comme pour Mapillary).
function morceaux(trace) {
  const out = [];
  let debut = 0;
  for (let i = 1; i <= trace.length; i++) {
    if (i === trace.length || km(trace[debut], trace[i]) > 0.8) {
      const seg = trace.slice(debut, Math.min(i + 1, trace.length));
      const lats = seg.map((p) => p[0]), lons = seg.map((p) => p[1]);
      const m = 0.0005;
      out.push([Math.min(...lons) - m, Math.min(...lats) - m, Math.max(...lons) + m, Math.max(...lats) + m]);
      debut = i;
    }
  }
  return out;
}

async function chercherPanoramax(b) {
  const params = new URLSearchParams({ bbox: b.map((x) => x.toFixed(6)).join(','), limit: '200' });
  for (let essai = 0; essai < 5; essai++) {
    try {
      const res = await fetch(`${PANORAMAX}?${params}`, { headers: { 'User-Agent': UA, Accept: 'application/geo+json' } });
      if (res.ok) return (await res.json()).features ?? [];
      console.warn(`Panoramax HTTP ${res.status}`);
      if (res.status === 400 || res.status === 404) return [];
    } catch (e) {
      console.warn(`Panoramax : ${e.message}`);
    }
    await sleep(3000 * (essai + 1));
  }
  return null;
}

// Vitesse médiane (km/h) des photos d'une même séquence : > 10 km/h = prises en voiture ou à vélo.
function vitesses(features) {
  const parSeq = new Map();
  for (const f of features) {
    const t = Date.parse(f.properties?.datetime ?? '');
    const g = f.geometry?.coordinates;
    if (!f.collection || !t || !g) continue;
    if (!parSeq.has(f.collection)) parSeq.set(f.collection, []);
    parSeq.get(f.collection).push({ t, c: [g[1], g[0]] });
  }
  const out = new Map();
  for (const [seq, pts] of parSeq) {
    pts.sort((a, b) => a.t - b.t);
    const v = [];
    for (let k = 1; k < pts.length; k++) {
      const dt = (pts[k].t - pts[k - 1].t) / 3600000;
      if (dt <= 0.5 / 3600 || dt > 120 / 3600) continue;
      v.push(km(pts[k].c, pts[k - 1].c) / dt);
    }
    if (v.length >= 2) out.set(seq, v.sort((a, b) => a - b)[Math.floor(v.length / 2)]);
  }
  return out;
}

async function panoramax(trace, cumul, total) {
  if (panoramaxRefus >= 8) return []; // service indisponible : on continue avec Commons seulement
  const vus = new Map();
  for (const b of morceaux(trace)) {
    const liste = await chercherPanoramax(b);
    if (liste === null) { panoramaxRefus++; return []; }
    for (const f of liste) vus.set(f.id, f);
    await sleep(200);
  }
  panoramaxRefus = 0;
  const feats = [...vus.values()];
  const v = vitesses(feats);
  const out = [];
  for (const f of feats) {
    const pr = f.properties ?? {};
    const champ = pr['pers:interior_orientation']?.field_of_view;
    if (champ && champ >= 180) continue; // 360°
    const vit = v.get(f.collection);
    if (vit == null || vit > 10) continue; // en voiture ou à vélo (ou inconnu : prudence)
    const date = new Date(pr.datetime ?? 0);
    if (date.getFullYear() < 2018) continue;
    const url = f.assets?.sd?.href ?? f.assets?.hd?.href;
    const g = f.geometry?.coordinates;
    if (!url || !g || refusee(`pan:${f.id}`)) continue;
    const c = [g[1], g[0]];
    const { d, j } = distTrace(c, trace);
    if (d > DIST_PANORAMAX) continue;
    const mois = date.getMonth();
    const auteur = (f.providers ?? pr.providers ?? []).find((x) => x.roles?.includes('producer'))?.name;
    out.push({
      s: 1.5 + (mois >= 4 && mois <= 9 ? 0.4 : 0) - d * 10,
      p: Math.round((cumul[j] / total) * 100) / 100, lat: c[0], lon: c[1],
      photo: {
        url,
        auteur: `${auteur ? auteur.slice(0, 40) + ' · ' : ''}Panoramax`,
        licence: pr.license ?? f.license ?? 'CC BY-SA 4.0',
        page: `https://api.panoramax.xyz/#focus=pic&pic=${f.id}`,
        pan: f.id,
      },
    });
  }
  return out;
}

function total_km(t) {
  let s = 0;
  for (let i = 1; i < t.length; i++) s += km(t[i - 1], t[i]);
  return s;
}

await writeFile(fichier, JSON.stringify(randos));
const nb = randos.filter((r) => r.galerie?.length).length;
const photos = randos.reduce((s, r) => s + (r.galerie?.length ?? 0), 0);
console.log(`Fini pour ce passage : ${faites} randos traitées. Zone : ${nb}/${randos.length} randos avec une galerie, ${photos} photos.`);
if (restantes) console.log(`INCOMPLET : ${restantes} randos restent pour le prochain passage.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `incomplet=${restantes ? 'oui' : 'non'}\n`);
