// Refuges et cabanes près du tracé de chaque rando d'une zone, avec leurs infos pratiques
// (gardé ou non, places, eau, poêle…), depuis refuges.info (données CC BY-SA, © les contributeurs de Refuges.info).
// Usage : node scripts/refuges.mjs <zone>
// r.refuges = [{ id, nom, genre: 'garde'|'cabane'|'gite', km, p, alt?, places?, eau?, poele?, cheminee?, couvertures?, latrines?, bois?, ferme?, lien }]
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const regions = JSON.parse(await readFile('regions.json', 'utf8'));
const [s, o, n, e] = regions[zone].bbox;
const UA = 'Trekora-data/1.0 (+https://github.com/Airseg/Trekora-data)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 7 = cabane non gardée, 9 = gîte d'étape, 10 = refuge gardé
const url = `https://www.refuges.info/api/bbox?bbox=${o - 0.05},${s - 0.05},${e + 0.05},${n + 0.05}&type_points=7,9,10&format=geojson&detail=complet&format_texte=texte&nb_points=all`;
let geo = null;
for (let essai = 0; essai < 5 && !geo; essai++) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) geo = await r.json();
    else console.warn(`refuges.info : HTTP ${r.status}`);
  } catch (err) {
    console.warn(`refuges.info : ${err.message}`);
  }
  if (!geo) await sleep(10000 * (essai + 1));
}
if (!geo) throw new Error('refuges.info indisponible');
const feats = geo.features ?? [];
console.log(`${feats.length} refuges/cabanes dans la zone`);
if (feats[0]) console.log('Exemple :', JSON.stringify(feats[0]).slice(0, 1500));

// Les champs de refuges.info sont souvent { nom, valeur } ; on lit la valeur quelle que soit la forme.
const val = (x) => (x && typeof x === 'object' && 'valeur' in x ? x.valeur : x);
const oui = (x) => {
  const v = val(x);
  if (v === null || v === undefined || v === '') return undefined;
  if (v === true || v === 1 || v === '1' || /^oui$/i.test(String(v))) return true;
  if (v === false || v === 0 || v === '0' || /^non$/i.test(String(v))) return false;
  return undefined;
};
const nombre = (x) => {
  const v = Number(val(x));
  return Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
};
function info(ic, ...cles) {
  if (!ic) return undefined;
  for (const [k, v] of Object.entries(ic)) {
    const nom = `${k} ${v && typeof v === 'object' ? v.nom ?? '' : ''}`.toLowerCase();
    if (cles.some((c) => nom.includes(c))) return oui(v);
  }
  return undefined;
}
const pois = [];
for (const f of feats) {
  const pr = f.properties ?? {};
  const [lon, lat] = f.geometry?.coordinates ?? [];
  if (!lat) continue;
  const typeTxt = String(val(pr.type) ?? pr.type?.id ?? '').toLowerCase();
  const typeId = Number(pr.type?.id ?? 0);
  const genre = typeId === 10 || /gard[ée]/.test(typeTxt) && !/non gard/.test(typeTxt) ? 'garde' : typeId === 9 || /g[iî]te/.test(typeTxt) ? 'gite' : 'cabane';
  const ic = pr.info_comp ?? {};
  const etat = `${pr.etat?.id ?? ''} ${val(pr.etat) ?? ''}`.toLowerCase();
  pois.push({
    id: pr.id ?? f.id,
    nom: String(val(pr.nom) ?? 'Refuge').trim(),
    genre,
    p: [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5],
    alt: nombre(pr.coord?.alt ?? pr.altitude),
    places: nombre(pr.places),
    eau: info(ic, 'eau'),
    poele: info(ic, 'poele', 'poêle'),
    cheminee: info(ic, 'cheminee', 'cheminée'),
    couvertures: info(ic, 'couverture'),
    latrines: info(ic, 'latrine'),
    bois: info(ic, 'bois'),
    murManquant: info(ic, 'manque_un_mur', 'manque un mur'),
    ferme: /ferm|d[ée]trui|ruine|detruit/.test(etat) || undefined,
    lien: pr.lien ?? `https://www.refuges.info/point/${pr.id ?? f.id}`,
  });
}

const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(x));
}
const CELL = 0.01;
const grille = new Map();
for (const q of pois) {
  const k = `${Math.floor(q.p[0] / CELL)}:${Math.floor(q.p[1] / CELL)}`;
  if (!grille.has(k)) grille.set(k, []);
  grille.get(k).push(q);
}
const autour = (p) => {
  const i = Math.floor(p[0] / CELL), j = Math.floor(p[1] / CELL);
  const out = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(...(grille.get(`${i + a}:${j + b}`) ?? []));
  return out;
};

const randos = JSON.parse(await readFile(fichier, 'utf8'));
let avec = 0;
for (const r of randos) {
  const t = r.trace ?? [];
  if (t.length < 2) continue;
  const cumul = [0];
  for (let i = 1; i < t.length; i++) cumul.push(cumul[i - 1] + dist(t[i - 1], t[i]));
  const kmAller = r.km ? (r.allerRetour ? r.km / 2 : r.km) : cumul.at(-1) / 1000;
  const echelle = kmAller / (cumul.at(-1) / 1000 || 1);
  const trouves = new Map();
  for (let i = 0; i < t.length; i++) {
    for (const q of autour(t[i])) {
      if (trouves.has(q.id)) continue;
      if (dist(q.p, t[i]) <= 200) {
        const x = { ...q, km: Math.round((cumul[i] / 1000) * echelle * 10) / 10 };
        for (const k of Object.keys(x)) if (x[k] === undefined) delete x[k];
        trouves.set(q.id, x);
      }
    }
  }
  const liste = [...trouves.values()].sort((a, b) => a.km - b.km).slice(0, 5);
  if (liste.length) { r.refuges = liste; avec++; } else delete r.refuges;
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${avec} randos sur ${randos.length} passent par un refuge ou une cabane`);
