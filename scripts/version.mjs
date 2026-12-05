// Écrit data/versions/<zone>.json : une petite « étiquette » du fichier de randos d'une zone.
// L'app la lit (fichier minuscule, à jour en quelques minutes) pour savoir si elle doit
// re-télécharger la zone, par exemple quand des photos ont été ajoutées.
// Usage : node scripts/version.mjs <zone> [<zone>…]  (sans argument : toutes les zones présentes)
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const DOSSIER = process.env.DOSSIER || 'data';
const zones = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(DOSSIER).filter((f) => /^randos-.+\.json$/.test(f)).map((f) => f.slice(7, -5));

mkdirSync(`${DOSSIER}/versions`, { recursive: true });
for (const zone of zones) {
  let texte;
  try {
    texte = readFileSync(`${DOSSIER}/randos-${zone}.json`, 'utf8');
  } catch {
    continue;
  }
  const liste = JSON.parse(texte);
  const v = {
    v: createHash('sha1').update(texte).digest('hex').slice(0, 12),
    n: liste.length,
    photos: liste.filter((r) => r.photo).length,
    galeries: liste.filter((r) => r.galerie?.length).length,
  };
  writeFileSync(`${DOSSIER}/versions/${zone}.json`, JSON.stringify(v) + '\n');
  console.log(zone, v);
}
