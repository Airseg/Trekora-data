// Photos DU LIEU lui-même : pour chaque destination OpenStreetMap (lac, sommet, refuge, cascade…), si OSM donne un lien
// Wikimedia Commons (tag wikimedia_commons) ou Wikidata (image P18, catégorie P373), on ajoute les vraies photos de ce lieu.
// Ce sont les photos les plus fiables : elles montrent exactement la destination, sans distance à deviner.
// Usage : node scripts/lieux-commons.mjs <zone>
// Reprise : lieuxV === VERSION → randos déjà faites. Écrit « INCOMPLET » si le temps manque.
import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { pasUnPaysage, photoDouteuse, refusee } from './filtre-photos.mjs';

const zone = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const UA = 'Trekora-data/1.0 (https://github.com/Airseg/Trekora-data; open data hiking app) node-fetch';
const VERSION = 1;
const MAX_LIEU = 6; // photos du lieu ajoutées par rando
const MAX_TOTAL = 10;
const FIN = Date.now() + Number(process.env.LIEUX_MAX_MIN ?? 50) * 60000;
const LICENCE_OK = /^(CC[ -]BY(?![ -]?(NC|ND))|CC0|Public domain|PD|etalab|No restrictions|FAL|Attribution|Copyrighted free use)/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const texte = (html) => (html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function json(url, essais = 5) {
  for (let i = 0; i < essais; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA } });
      if (res.ok) return await res.json();
      if (res.status === 404 || res.status === 410) return null;
      if (res.status === 429 || res.status >= 500) await sleep(Math.min(120, Number(res.headers.get('retry-after')) || 20 * (i + 1)) * 1000);
      else return null;
    } catch (e) {
      await sleep(3000 * (i + 1));
    }
  }
  return undefined; // échec réseau : on réessaiera au prochain passage
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
const afaire = randos.filter((r) => r.lieuxV !== VERSION);

// 1. Tags OSM de chaque destination (par paquets)
const element = (r) => {
  const m = /^dest-(node|way|relation)-(\d+)$/.exec(r.id) ?? /^osm-(\d+)$/.exec(r.id);
  if (!m) return null;
  return m.length === 3 ? { type: m[1], id: m[2] } : { type: 'relation', id: m[1] };
};
const tags = new Map(); // "type/id" -> tags
let echecOsm = false;
for (const type of ['node', 'way', 'relation']) {
  const ids = [...new Set(afaire.map(element).filter((e) => e?.type === type).map((e) => e.id))];
  for (let i = 0; i < ids.length && !echecOsm; i += 100) {
    if (Date.now() > FIN) break;
    const lot = ids.slice(i, i + 100);
    const res = await json(`https://api.openstreetmap.org/api/0.6/${type}s.json?${type}s=${lot.join(',')}`);
    if (res === undefined) { echecOsm = true; break; }
    for (const el of res?.elements ?? []) tags.set(`${type}/${el.id}`, el.tags ?? {});
    await sleep(300);
  }
}
if (echecOsm) console.warn('API OSM indisponible : passage incomplet');

// 2. Wikidata : catégorie Commons (P373) et image (P18)
const qids = [...new Set([...tags.values()].map((t) => t.wikidata).filter((q) => /^Q\d+$/.test(q ?? '')))];
const wd = new Map(); // Q -> { cat, img }
for (let i = 0; i < qids.length; i += 50) {
  if (Date.now() > FIN) break;
  const lot = qids.slice(i, i + 50);
  const res = await json(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${lot.join('|')}`);
  for (const [q, e] of Object.entries(res?.entities ?? {})) {
    wd.set(q, {
      cat: e.claims?.P373?.[0]?.mainsnak?.datavalue?.value,
      img: e.claims?.P18?.[0]?.mainsnak?.datavalue?.value,
    });
  }
  await sleep(300);
}

// 3. Photos Commons d'une catégorie ou d'un fichier
const dejaCat = new Map();
async function pagesDe({ cat, fichierNom }) {
  const base = {
    action: 'query', format: 'json', prop: 'imageinfo|categories', cllimit: 'max', clshow: '!hidden',
    iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1000', iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal', maxlag: '5',
  };
  const params = cat
    ? new URLSearchParams({ ...base, generator: 'categorymembers', gcmtitle: `Category:${cat.replace(/^Category:/i, '')}`, gcmtype: 'file', gcmlimit: '60' })
    : new URLSearchParams({ ...base, titles: `File:${fichierNom.replace(/^File:/i, '')}` });
  const cle = params.toString();
  if (dejaCat.has(cle)) return dejaCat.get(cle);
  const res = await json(`https://commons.wikimedia.org/w/api.php?${params}`);
  if (res === undefined) return undefined;
  const pages = Object.values(res?.query?.pages ?? {});
  dejaCat.set(cle, pages);
  await sleep(500);
  return pages;
}

function retenues(pages) {
  const out = [];
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!ii || ii.mime !== 'image/jpeg') continue;
    if (!LICENCE_OK.test(ii.extmetadata?.LicenseShortName?.value ?? '')) continue;
    if (photoDouteuse(pg.title, texte(ii.extmetadata?.Artist?.value), pg.categories) || pasUnPaysage(pg.title, pg.categories)) continue;
    if (Math.max(ii.width, ii.height) < 1000 || ii.height > ii.width * 1.05 || ii.width > ii.height * 1.9) continue;
    const prise = String(ii.extmetadata?.DateTimeOriginal?.value ?? '').match(/(1[89]\d\d|20\d\d)/);
    if (prise && Number(prise[1]) < 1995) continue;
    const url = ii.thumburl ?? ii.url;
    if (refusee(url) || refusee(pg.title)) continue;
    out.push({
      url,
      auteur: texte(ii.extmetadata?.Artist?.value).slice(0, 60) || undefined,
      licence: ii.extmetadata?.LicenseShortName?.value,
      page: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(pg.title)}`,
      score: ii.width * ii.height,
    });
  }
  return out.sort((a, b) => b.score - a.score).map(({ score, ...ph }) => ph);
}

let faites = 0, avec = 0, restantes = 0, ajoutees = 0;
for (const r of afaire) {
  if (Date.now() > FIN) { restantes++; continue; }
  const el = element(r);
  const t = el ? tags.get(`${el.type}/${el.id}`) : null;
  if (el && !t && echecOsm) { restantes++; continue; }
  const sources = [];
  const commons = t?.wikimedia_commons;
  if (commons) sources.push(/^File:/i.test(commons) ? { fichierNom: commons } : { cat: commons });
  const w = wd.get(t?.wikidata);
  if (w?.cat) sources.push({ cat: w.cat });
  if (w?.img) sources.push({ fichierNom: w.img });
  let echec = false;
  const trouvees = [];
  for (const src of sources) {
    const pages = await pagesDe(src);
    if (pages === undefined) { echec = true; break; }
    trouvees.push(...retenues(pages));
  }
  if (echec) { restantes++; continue; }
  const deja = new Set([r.photo?.url, ...(r.galerie ?? []).map((g) => g.url)]);
  const nouvelles = [];
  for (const ph of trouvees) {
    if (deja.has(ph.url)) continue;
    deja.add(ph.url);
    nouvelles.push(ph);
    if (nouvelles.length >= MAX_LIEU) break;
  }
  if (nouvelles.length) {
    // Photos du lieu : mises en tête, rattachées à l'arrivée du chemin (la destination)
    const photos = [...nouvelles.map((ph) => ({ ...ph, p: 0.97, lieu: true })), ...(r.photo ? [{ ...r.photo, p: r.photo.p ?? 0.5 }] : []), ...(r.galerie ?? [])].slice(0, MAX_TOTAL);
    const { p, ...tete } = photos[0];
    r.photo = tete;
    r.galerie = photos.slice(1);
    ajoutees += nouvelles.length;
    avec++;
  }
  r.lieuxV = VERSION;
  faites++;
}

await writeFile(fichier, JSON.stringify(randos));
console.log(`Fini pour ce passage : ${faites} randos vues, ${avec} avec des photos du lieu (${ajoutees} photos). Destinations avec lien Commons/Wikidata : ${[...tags.values()].filter((t) => t.wikimedia_commons || t.wikidata).length}/${tags.size}.`);
if (restantes) console.log(`INCOMPLET : ${restantes} randos restent pour le prochain passage.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `incomplet=${restantes ? 'oui' : 'non'}\n`);
