// Profil d'altitude de chaque rando d'une zone : altitudes IGN (gratuites) à intervalles réguliers le long du tracé.
// Usage : node scripts/profil.mjs <zone>      Altitudes © IGN (RGE ALTI).
// r.profil = [z0, z1, …] (mètres, entiers), points espacés régulièrement du départ à la fin du tracé importé
// (pour un aller-retour : l'aller seulement, l'app ajoute le retour en miroir).
import { readFile, writeFile } from 'node:fs/promises';

const zone = process.argv[2];
if (!zone) throw new Error('Zone manquante');
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const ALTI = 'https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json';
const UA = 'Trekora-import/0.1 (+https://github.com/Airseg/Trekora-data)';
const FIN = Date.now() + Number(process.env.PROFIL_MAX_MIN ?? 45) * 60000;
const POINTS = 80;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(x));
}
// n points également espacés (en distance) sur le tracé
function regulier(t, n) {
  const cumul = [0];
  for (let i = 1; i < t.length; i++) cumul.push(cumul[i - 1] + dist(t[i - 1], t[i]));
  const total = cumul.at(-1);
  const out = [];
  let j = 1;
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1);
    while (j < t.length - 1 && cumul[j] < d) j++;
    const a = t[j - 1], b = t[j];
    const seg = cumul[j] - cumul[j - 1] || 1;
    const f = Math.max(0, Math.min(1, (d - cumul[j - 1]) / seg));
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}
async function altitudes(pts) {
  const body = {
    lon: pts.map((p) => p[1].toFixed(6)).join('|'), lat: pts.map((p) => p[0].toFixed(6)).join('|'),
    resource: 'ign_rge_alti_wld', delimiter: '|', indent: 'false', measures: 'false', zonly: 'true',
  };
  for (let essai = 0; essai < 6; essai++) {
    try {
      const r = await fetch(ALTI, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) return (await r.json()).elevations.map((e) => (typeof e === 'number' ? e : e.z));
      console.warn(`Altimétrie : HTTP ${r.status}`);
    } catch (e) {
      console.warn(`Altimétrie : ${e.message}`);
    }
    await sleep(3000 * (essai + 1));
  }
  return null;
}

const randos = JSON.parse(await readFile(fichier, 'utf8'));
const a_faire = randos.filter((r) => !r.profil && r.trace?.length >= 2);
let faits = 0, restants = 0;
// Lots de 12 randos (≤ 960 points) par requête
for (let i = 0; i < a_faire.length; i += 12) {
  if (Date.now() > FIN) { restants = a_faire.length - i; break; }
  const lot = a_faire.slice(i, i + 12);
  const pts = lot.flatMap((r) => regulier(r.trace, POINTS));
  const z = await altitudes(pts);
  if (!z || z.length !== pts.length) { console.warn('Lot sauté'); continue; }
  lot.forEach((r, k) => {
    const zs = z.slice(k * POINTS, (k + 1) * POINTS);
    if (zs.some((v) => typeof v !== 'number' || v < -100)) return; // hors couverture IGN
    r.profil = zs.map((v) => Math.round(v));
    faits++;
  });
  if ((i / 12) % 20 === 0) console.log(`${i + lot.length}/${a_faire.length}`);
  await sleep(300);
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${faits} profils ajoutés ; ${randos.filter((r) => r.profil).length}/${randos.length} randos ont un profil.${restants ? ` INCOMPLET : ${restants} restent.` : ''}`);
