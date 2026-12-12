// Retire des randos d'une zone les photos douteuses déjà enregistrées (photo principale, galerie, Mapillary),
// dont celles refusées à la main par Romane (data/photos-refusees.json).
// Les randos sans photo principale en retrouveront une au prochain passage.
// Usage : node scripts/nettoyer-photos.mjs <zone>   (zone = « toutes » pour tout le dossier)
import { readdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { pasUnPaysage, photoDouteuse, refusee } from './filtre-photos.mjs';

const dossier = process.env.DOSSIER ?? 'data';
const zones = process.argv[2] === 'toutes'
  ? readdirSync(dossier).filter((f) => /^randos-.+\.json$/.test(f)).map((f) => f.slice(7, -5))
  : [process.argv[2]];
const titre = (ph) => String(ph.page ?? ph.url).split('File:').pop();
const LICENCE_OK = /^(CC[ -]BY(?![ -]?(NC|ND))|CC0|Public domain|PD|etalab|No restrictions|FAL|Attribution|Copyrighted free use)/i;
const mauvaise = (ph) => (ph.licence && !LICENCE_OK.test(ph.licence)) || refusee(ph.url) || refusee(titre(ph)) || photoDouteuse(titre(ph), ph.auteur) || pasUnPaysage(titre(ph));

for (const zone of zones) {
  const fichier = `${dossier}/randos-${zone}.json`;
  const randos = JSON.parse(await readFile(fichier, 'utf8'));
  let principales = 0, galerie = 0, mly = 0;
  for (const r of randos) {
    if (r.photo && mauvaise(r.photo)) { delete r.photo; principales++; }
    if (r.galerie) {
      const avant = r.galerie.length;
      r.galerie = r.galerie.filter((ph) => !mauvaise(ph));
      galerie += avant - r.galerie.length;
    }
    if (r.mapillary) {
      const avant = r.mapillary.length;
      r.mapillary = r.mapillary.filter((m) => !refusee(`mly:${m.id}`));
      mly += avant - r.mapillary.length;
    }
    if (r.panoramax) r.panoramax = r.panoramax.filter((m) => !refusee(`pan:${m.id}`));
    // Plus de photo principale : la première photo de la galerie la remplace
    if (!r.photo && r.galerie?.length) {
      const { p, ...g } = r.galerie[0];
      r.photo = g;
      r.galerie = r.galerie.slice(1);
    }
  }
  if (principales + galerie + mly) await writeFile(fichier, JSON.stringify(randos));
  console.log(`${zone} : ${principales} principales, ${galerie} de galerie, ${mly} Mapillary retirées`);
}
