// Retire des randos d'une zone les photos douteuses déjà enregistrées (photo principale et galerie).
// Les randos sans photo principale en retrouveront une au prochain passage de photos-commons.mjs.
// Usage : node scripts/nettoyer-photos.mjs <zone>
import { readFile, writeFile } from 'node:fs/promises';
import { pasUnPaysage, photoDouteuse } from './filtre-photos.mjs';

const zone = process.argv[2];
const fichier = `${process.env.DOSSIER ?? 'data'}/randos-${zone}.json`;
const randos = JSON.parse(await readFile(fichier, 'utf8'));
const titre = (ph) => String(ph.page ?? ph.url).split('File:').pop();
let principales = 0, galerie = 0;
for (const r of randos) {
  if (r.photo && (photoDouteuse(titre(r.photo), r.photo.auteur) || pasUnPaysage(titre(r.photo)))) { delete r.photo; principales++; }
  if (r.galerie) {
    const avant = r.galerie.length;
    r.galerie = r.galerie.filter((ph) => !photoDouteuse(titre(ph), ph.auteur) && !pasUnPaysage(titre(ph)));
    galerie += avant - r.galerie.length;
  }
}
await writeFile(fichier, JSON.stringify(randos));
console.log(`${zone} : ${principales} photos principales et ${galerie} photos de galerie retirées`);
