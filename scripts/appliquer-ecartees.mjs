// Retire de TOUTES les zones les randos écartées par le contrôle de fiabilité dans une zone.
// Une rando qui chevauche deux zones (grand trek, bordure) peut être jugée différemment dans chacune :
// la décision la plus prudente s'applique partout. « garder » (corrections.json) reste prioritaire.
// Usage : node scripts/appliquer-ecartees.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const D = process.env.DOSSIER ?? 'data';
let garder = new Set();
try {
  const c = JSON.parse(readFileSync('scripts/corrections.json', 'utf8'));
  garder = new Set(Object.values(c).flatMap((z) => (z && typeof z === 'object' ? z.garder ?? [] : [])));
} catch {}
const ids = new Set();
for (const f of readdirSync(`${D}/ecartees`)) for (const r of JSON.parse(readFileSync(`${D}/ecartees/${f}`, 'utf8')).randos) if (!garder.has(r.id)) ids.add(r.id);
let total = 0;
for (const f of readdirSync(D).filter((x) => /^randos-.+\.json$/.test(x))) {
  const liste = JSON.parse(readFileSync(`${D}/${f}`, 'utf8'));
  const reste = liste.filter((r) => !ids.has(r.id));
  if (reste.length !== liste.length) { writeFileSync(`${D}/${f}`, JSON.stringify(reste)); total += liste.length - reste.length; console.log(f, liste.length - reste.length); }
}
console.log('retirées en plus :', total);
