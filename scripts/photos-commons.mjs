// Vraies photos libres pour chaque rando, trouvées sur Wikimedia Commons autour de la destination
// (ou du milieu de l'itinéraire). Gratuit, licences libres : on garde l'auteur et la licence pour le crédit.
// Usage : node scripts/photos-commons.mjs grenoble
// Modifie assets/data/randos-<region>.json (champ photo).

import { readFile, writeFile } from 'node:fs/promises';

const region = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'assets/data'}/randos-${region}.json`;
const API = 'https://commons.wikimedia.org/w/api.php';
const UA = 'Trekora-photos/0.1 (open data hiking app)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    prop: 'imageinfo|coordinates',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1000',
    iiextmetadatafilter: 'Artist|LicenseShortName',
  });
  for (let essai = 0; essai < 4; essai++) {
    try {
      const res = await fetch(`${API}?${params}`, { headers: { 'User-Agent': UA } });
      if (res.ok) return Object.values((await res.json()).query?.pages ?? {});
      console.warn(`Commons HTTP ${res.status}`);
    } catch (e) {
      console.warn(`Commons : ${e.message}`);
    }
    await sleep(3000 * (essai + 1));
  }
  return [];
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
const utilisees = new Map(); // url -> nombre de randos qui l'utilisent
let trouvees = 0;

for (const [i, r] of randos.entries()) {
  // Destination (fin de l'aller) pour les randos « destination », milieu du tracé sinon.
  const p = r.id.startsWith('dest-') ? r.trace.at(-1) : r.trace[Math.floor(r.trace.length / 2)];
  const cles = mots(r.nom.split(' depuis ')[0]);
  let pages = await chercher(p[0], p[1], 1500);
  if (pages.length < 3) pages = pages.concat(await chercher(p[0], p[1], 5000));
  let meilleure = null;
  let score = -Infinity;
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!ii || ii.mime !== 'image/jpeg' || MAUVAIS.test(pg.title)) continue;
    if (ii.width < 1000 || ii.width < ii.height * 1.15) continue; // paysage, assez grande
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
    };
    utilisees.set(ii.url, (utilisees.get(ii.url) ?? 0) + 1);
    trouvees++;
  } else {
    delete r.photo;
  }
  if ((i + 1) % 50 === 0) console.log(`${i + 1}/${randos.length} randos, ${trouvees} photos`);
  await sleep(250);
}

await writeFile(fichier, JSON.stringify(randos));
console.log(`Fini : ${trouvees}/${randos.length} randos avec une vraie photo.`);
