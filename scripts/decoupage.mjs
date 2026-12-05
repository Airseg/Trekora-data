// Découpe la France en zones de la taille de « Autour de Grenoble » (0,7° × 0,9°), montagne d'abord.
// Usage : node scripts/decoupage.mjs  → regions.json (zones dans l'ordre d'import)
import { readFile, writeFile } from 'node:fs/promises';

const deps = JSON.parse(await readFile(new URL('./departements.json', import.meta.url), 'utf8'));
// Ordre d'import : grands massifs d'abord (Alpes, Pyrénées, Corse, Massif central, Vosges, Jura…).
const PRIORITE = ['74', '73', '05', '38', '04', '06', '65', '64', '09', '66', '2A', '2B', '63', '15', '43', '48', '26', '88', '68', '67', '25', '39', '01', '07', '12', '83', '84', '30', '34', '11', '31'];
const MONTAGNE = new Set(['73', '74', '38', '05', '04', '06', '65', '64', '09', '66', '31', '2A', '2B', '63', '15', '43', '48', '88', '68', '67', '25', '39', '01', '26', '07', '12', '30', '34', '11', '90', '19', '42', '83', '84']);
const DLAT = 0.7, DLON = 0.9, LAT0 = 44.75, LON0 = 5.45; // grille calée sur la zone de Grenoble

const dedans = (x, y, ring) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const depDe = (lon, lat) => deps.find((d) => d.rings.some((r) => dedans(lon, lat, r)));
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const zones = [];
for (let i = -6; i <= 9; i++) {
  for (let j = -12; j <= 6; j++) {
    const s = +(LAT0 + i * DLAT).toFixed(2), o = +(LON0 + j * DLON).toFixed(2);
    const compte = new Map();
    const codes = new Map();
    let montagne = 0, total = 0;
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) {
      const d = depDe(o + ((b + 0.5) * DLON) / 6, s + ((a + 0.5) * DLAT) / 6);
      if (!d) continue;
      total++;
      if (MONTAGNE.has(d.code)) montagne++;
      compte.set(d.nom, (compte.get(d.nom) ?? 0) + 1);
      codes.set(d.nom, d.code);
    }
    if (total < 2) continue; // presque tout en mer ou à l'étranger
    const noms = [...compte.entries()].sort((x, y) => y[1] - x[1]).map(([n]) => n);
    zones.push({ bbox: [s, o, +(s + DLAT).toFixed(2), +(o + DLON).toFixed(2)], nom: noms.slice(0, 2).join(' / '), principal: noms[0], rang: PRIORITE.includes(codes.get(noms[0])) ? PRIORITE.indexOf(codes.get(noms[0])) : 99, montagne: montagne / total, total });
  }
}
zones.sort((a, b) => a.rang - b.rang || b.montagne - a.montagne || b.total - a.total);
const out = {};
const vus = new Map();
for (const z of zones) {
  let id = z.bbox[0] === LAT0 && z.bbox[1] === LON0 ? 'grenoble' : slug(z.principal);
  if (id !== 'grenoble') { const n = (vus.get(id) ?? 0) + 1; vus.set(id, n); if (n > 1) id += `-${n}`; }
  out[id] = { bbox: z.bbox, nom: id === 'grenoble' ? 'Autour de Grenoble' : z.nom };
}
await writeFile('regions.json', JSON.stringify(out, null, 1));
console.log(`${Object.keys(out).length} zones`, Object.keys(out).slice(0, 15).join(', '));
