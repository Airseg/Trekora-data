// Vraies photos libres pour chaque rando, trouvées sur Wikimedia Commons autour de la destination
// (ou du milieu de l'itinéraire). Gratuit, licences libres : on garde l'auteur et la licence pour le crédit.
// Usage : node scripts/photos-commons.mjs grenoble
// Modifie assets/data/randos-<region>.json (champ photo).

import { readFile, writeFile } from 'node:fs/promises';
import { pasUnPaysage, photoDouteuse, refusee } from './filtre-photos.mjs';

const region = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'assets/data'}/randos-${region}.json`;
const API = 'https://commons.wikimedia.org/w/api.php';
// Wikimedia demande un User-Agent qui dit qui on est et comment nous joindre (sinon : HTTP 429).
const UA = 'Trekora-data/1.0 (https://github.com/Airseg/Trekora-data; open data hiking app) node-fetch';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let refus = 0; // refus « trop de requêtes » d'affilée
const FIN = Date.now() + Number(process.env.PHOTOS_MAX_MIN ?? 25) * 60000; // on s'arrête à temps pour enregistrer

// Images à éviter : cartes, schémas, panneaux, logos, intérieurs…
const MAUVAIS = /\b(map|carte|plan|logo|blason|coat|panneau|sign|diagram|sch[ée]ma|profil|topo|gpx|cadastre|église.*int[ée]rieur|interior|vitrail|stained|plaque|portrait|affiche|poster|bus|train|gare|voiture|car)\b|\.(svg|png|gif|tif)$/i;
const MOTS_VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'depuis', 'et', 'au', 'aux', 'par', 'en', 'sur', 'boucle', 'tour', 'sentier', 'circuit', 'lac', 'col', 'pic']);

const sansAccent = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const mots = (s) => sansAccent(s).split(/[^a-z0-9]+/).filter((m) => m.length > 2 && !MOTS_VIDES.has(m));
const texte = (html) => (html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function chercher(lat, lon, rayon) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'geosearch',
    ggscoord: `${lat}|${lon}`,
    ggsradius: String(rayon),
    ggsnamespace: '6',
    ggslimit: '30',
    prop: 'imageinfo|coordinates|categories',
    cllimit: 'max',
    clshow: '!hidden',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1000',
    iiextmetadatafilter: 'Artist|LicenseShortName',
  });
  params.set('maxlag', '5');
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
        const attente = Number(res.headers.get('retry-after')) || 30 * (essai + 1);
        await sleep(Math.min(attente, 120) * 1000);
        continue;
      }
    } catch (e) {
      console.warn(`Commons : ${e.message}`);
    }
    await sleep(3000 * (essai + 1));
  }
  return null; // échec : on ne touche pas à la photo existante
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
const utilisees = new Map(); // url -> nombre de randos qui l'utilisent
let trouvees = 0;

let deja = 0;
for (const [i, r] of randos.entries()) {
  if (r.photo) { // déjà trouvée lors d'un passage précédent : on reprend là où on s'était arrêté
    utilisees.set(r.photo.url, (utilisees.get(r.photo.url) ?? 0) + 1);
    deja++;
    continue;
  }
  if (Date.now() > FIN || refus >= 12) {
    console.log(refus >= 12 ? 'Commons refuse trop de requêtes : on s\'arrête, la suite au prochain passage.' : 'Temps écoulé : la suite au prochain passage.');
    break;
  }
  // Destination (fin de l'aller) pour les randos « destination », milieu du tracé sinon.
  const p = r.id.startsWith('dest-') ? r.trace.at(-1) : r.trace[Math.floor(r.trace.length / 2)];
  const cles = mots(r.nom.split(' depuis ')[0]);
  // Romane (11 déc.) : la photo doit montrer ce qu'on voit sur CETTE rando : plus de recherche à 5 km.
  const pages = await chercher(p[0], p[1], 3000);
  if (pages === null) continue;
  let meilleure = null;
  let score = -Infinity;
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!ii || ii.mime !== 'image/jpeg' || MAUVAIS.test(pg.title) || photoDouteuse(pg.title, texte(ii.extmetadata?.Artist?.value), pg.categories)) continue;
    if (ii.width < 1000 || ii.width < ii.height * 1.15) continue; // paysage, assez grande
    if (pasUnPaysage(pg.title, pg.categories)) continue; // pas de gros plans, objets, gens
    const c0 = pg.coordinates?.[0];
    if (!c0 || refusee(ii.thumburl ?? ii.url)) continue;
    if (!r.trace.some((t) => Math.hypot((t[0] - c0.lat) * 111, (t[1] - c0.lon) * 78) < 3)) continue; // dans la région du chemin (3 km)
    const titre = sansAccent(pg.title);
    let s = cles.filter((m) => titre.includes(m)).length * 3;
    const c = pg.coordinates?.[0];
    if (c) s -= Math.hypot((c.lat - p[0]) * 111, (c.lon - p[1]) * 78); // km
    s -= (utilisees.get(ii.url) ?? 0) * 2; // varier les photos entre randos voisines
    if (s > score) { score = s; meilleure = { pg, ii }; }
  }
  if (meilleure) {
    const { pg, ii } = meilleure;
    const meta = ii.extmetadata ?? {};
    r.photo = {
      url: ii.thumburl ?? ii.url,
      auteur: texte(meta.Artist?.value).slice(0, 60) || undefined,
      licence: meta.LicenseShortName?.value,
      page: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(pg.title)}`,
      coord: pg.coordinates?.[0] ? [Math.round(pg.coordinates[0].lat * 1e5) / 1e5, Math.round(pg.coordinates[0].lon * 1e5) / 1e5] : undefined,
    };
    utilisees.set(ii.url, (utilisees.get(ii.url) ?? 0) + 1);
    trouvees++;
  }
  if ((i + 1) % 50 === 0) {
    console.log(`${i + 1}/${randos.length} randos, ${trouvees} nouvelles photos`);
    await writeFile(fichier, JSON.stringify(randos)); // sauvegarde régulière
  }
  await sleep(600);
}

await writeFile(fichier, JSON.stringify(randos));
console.log(`Fini : ${trouvees} nouvelles photos, ${deja + trouvees}/${randos.length} randos avec une vraie photo.`);
