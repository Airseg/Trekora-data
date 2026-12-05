// Recopie un champ (ex. profil) d'une copie de travail vers la dernière version du fichier d'une zone,
// quand un autre workflow a poussé entre-temps. Usage : node scripts/fusion.mjs <zone> <champ> <copie.json>
import { readFile, writeFile } from 'node:fs/promises';
const [zone, champ, copie] = process.argv.slice(2);
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
// Champ absent dans la copie (ex. photo retirée car douteuse) : on le retire aussi.
const source = new Map(JSON.parse(await readFile(copie, 'utf8')).map((r) => [r.id, r[champ]]));
const randos = JSON.parse(await readFile(fichier, 'utf8'));
let n = 0;
for (const r of randos) {
  if (!source.has(r.id)) continue;
  const v = source.get(r.id);
  if (v === undefined) delete r[champ];
  else r[champ] = v;
  n++;
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${n} randos : champ ${champ} recopié`);
