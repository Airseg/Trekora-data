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
    if (essai >= 4) break; // Geofabrik injoignable : on passe au miroir openstreetmap.fr (régions françaises)
    console.error(`Index Geofabrik (essai ${essai}) : ${e.message}, nouvel essai dans ${essai} min`);
    await new Promise((r) => setTimeout(r, essai * 30000));
  }
}

// Secours (7 déc. : Geofabrik injoignable depuis GitHub) : extraits régionaux d'openstreetmap.fr.
// Boîtes approximatives des 13 régions [ouest, sud, est, nord]. Les pays voisins ne sont pas couverts.
if (!index) {
  const REGIONS = {
    auvergne_rhone_alpes: [2.06, 44.11, 7.19, 46.81], bourgogne_franche_comte: [2.85, 46.15, 7.14, 48.4],
    bretagne: [-5.15, 47.27, -1.01, 48.9], centre_val_de_loire: [0.05, 46.35, 3.13, 48.94], corse: [8.53, 41.33, 9.56, 43.03],
    grand_est: [3.38, 47.42, 8.24, 50.17], hauts_de_france: [1.37, 48.83, 4.26, 51.09], ile_de_france: [1.44, 48.12, 3.56, 49.24],
    normandie: [-1.95, 48.18, 1.8, 50.07], nouvelle_aquitaine: [-1.79, 42.77, 2.61, 47.18], occitanie: [-0.33, 42.33, 4.85, 45.05],
    pays_de_la_loire: [-2.56, 46.27, 0.92, 48.57], provence_alpes_cote_d_azur: [4.23, 42.98, 7.72, 45.13],
  };
  const ANCIENNES = {
    auvergne_rhone_alpes: ['auvergne', 'rhone_alpes'], bourgogne_franche_comte: ['bourgogne', 'franche_comte'],
    grand_est: ['alsace', 'lorraine', 'champagne_ardenne'], hauts_de_france: ['nord_pas_de_calais', 'picardie'],
    normandie: ['basse_normandie', 'haute_normandie'], nouvelle_aquitaine: ['aquitaine', 'limousin', 'poitou_charentes'],
    occitanie: ['languedoc_roussillon', 'midi_pyrenees'], provence_alpes_cote_d_azur: ['provence_alpes_cote_d_azur'],
  };
  const urls = Object.entries(REGIONS)
    .filter(([, [o, s, e, n]]) => o < est && e > ouest && s < nord && n > sud)
    .map(([id]) => {
      // Plusieurs noms possibles sur le miroir (« | » = essayer dans l'ordre, « + » = télécharger tous) :
      // nom actuel, avec tirets, puis anciennes régions d'avant 2016.
      const url = (n) => `https://download.openstreetmap.fr/extracts/europe/france/${n}-latest.osm.pbf`;
      const alt = [id, id.replace(/_/g, '-')].map(url);
      if (ANCIENNES[id]) alt.push(ANCIENNES[id].map(url).join('+'));
      return alt.join('|');
    });
  console.error('Index Geofabrik injoignable : extraits openstreetmap.fr utilisés');
  console.log(urls.join('\n'));
  console.log(`BBOX ${ouest},${sud},${est},${nord}`);
  process.exit(0);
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
