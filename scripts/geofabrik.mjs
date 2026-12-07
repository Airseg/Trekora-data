// Quels extraits Geofabrik couvrent une zone ? (remplace les serveurs Overpass publics, souvent saturés)
// Usage : node scripts/geofabrik.mjs <zone>  → une URL .osm.pbf par ligne, puis « BBOX ouest,sud,est,nord ».
// Données OpenStreetMap © contributeurs OSM (ODbL), extraits gratuits de download.geofabrik.de.
import { readFileSync } from 'node:fs';

const zone = process.argv[2];
const regions = JSON.parse(readFileSync(new URL('../regions.json', import.meta.url)));
const r = regions[zone];
if (!r) {
  console.error(`Zone inconnue : ${zone}`);
  process.exit(1);
}
const MARGE = 0.1; // degrés : les randos qui dépassent un peu de la zone restent entières
const [sud, ouest, nord, est] = [r.bbox[0] - MARGE, r.bbox[1] - MARGE, r.bbox[2] + MARGE, r.bbox[3] + MARGE];

// Geofabrik peut être injoignable un moment (vu le 7 déc.) : on réessaie pendant ~25 min
let index = null;
for (let essai = 1; !index; essai++) {
  try {
    const res = await fetch('https://download.geofabrik.de/index-v1.json', { headers: { 'User-Agent': 'Trekora-data (github.com/Airseg/Trekora-data)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    index = await res.json();
  } catch (e) {
    if (essai >= 10) throw new Error(`Index Geofabrik injoignable : ${e.message}`);
    console.error(`Index Geofabrik (essai ${essai}) : ${e.message}, nouvel essai dans ${essai} min`);
    await new Promise((r) => setTimeout(r, essai * 30000));
  }
}

// France par régions + pays voisins (petits pays entiers, grands pays par régions)
const PARENTS = new Set(['france', 'italy', 'spain', 'germany']);
const PAYS = new Set(['switzerland', 'monaco', 'andorra', 'belgium', 'luxembourg', 'liechtenstein']);
const boite = (geom) => {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const voir = (c) => (typeof c[0] === 'number' ? (b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]) : c.forEach(voir));
  voir(geom.coordinates);
  return b; // ouest, sud, est, nord
};
const urls = [];
for (const f of index.features) {
  const p = f.properties;
  if (!f.geometry || !p.urls?.pbf || !(PARENTS.has(p.parent) || PAYS.has(p.id))) continue;
  const [o, s, e, n] = boite(f.geometry);
  if (o < est && e > ouest && s < nord && n > sud) urls.push(p.urls.pbf);
}
if (!urls.length) throw new Error('Aucun extrait Geofabrik ne couvre cette zone');
console.log(urls.join('\n'));
console.log(`BBOX ${ouest},${sud},${est},${nord}`);
