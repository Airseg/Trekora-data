// Prochaine zone à contrôler (scripts/fiabilite.mjs) pour une « voie » : zone importée en entier
// et pas encore contrôlée avec les règles actuelles. Rien = tout est contrôlé.
// Usage : node scripts/prochaine-fiabilite.mjs <voie> <nbVoies>
import { existsSync, readFileSync } from 'node:fs';

const [voie, nb] = process.argv.slice(2).map(Number);
const REGLES = Number(/REGLES = (\d+)/.exec(readFileSync('scripts/fiabilite.mjs', 'utf8'))[1]);
const regles = (z) => {
  try {
    return JSON.parse(readFileSync(`data/ecartees/${z}.json`, 'utf8')).regles ?? 0;
  } catch {
    return 0;
  }
};
const ids = Object.keys(JSON.parse(readFileSync('regions.json', 'utf8')));
const id = ids.find((z, i) => i % nb === voie && existsSync(`data/randos-${z}.json`) && !existsSync(`data/import-${z}-reprise.json`) && regles(z) < REGLES);
process.stdout.write(id ?? '');
