// Recopie un champ (ex. profil) d'une copie de travail vers la dernière version du fichier d'une zone,
// quand un autre workflow a poussé entre-temps. Usage : node scripts/fusion.mjs <zone> <champ> <copie.json>
import { readFile, writeFile } from 'node:fs/promises';
const [zone, champ, copie] = process.argv.slice(2);
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const source = new Map(JSON.parse(await readFile(copie, 'utf8')).filter((r) => r[champ] !== undefined).map((r) => [r.id, r[champ]]));
const randos = JSON.parse(await readFile(fichier, 'utf8'));
let n = 0;
for (const r of randos) if (source.has(r.id)) { r[champ] = source.get(r.id); n++; }
await writeFile(fichier, JSON.stringify(randos));
console.log(`${n} randos : champ ${champ} recopié`);
