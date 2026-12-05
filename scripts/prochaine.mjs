// Donne la prochaine zone à importer pour une « voie » (plusieurs imports tournent en parallèle,
// chaque voie prend une zone sur N dans l'ordre de regions.json). Rien = tout est fait.
// Usage : node scripts/prochaine.mjs <voie> <nbVoies>
import { existsSync, readFileSync } from 'node:fs';

const [voie, nb] = process.argv.slice(2).map(Number);
const ids = Object.keys(JSON.parse(readFileSync('regions.json', 'utf8')));
const id = ids.find((r, i) => i % nb === voie && !existsSync(`data/randos-${r}.json`) && !existsSync(`data/import-${r}-reprise.json`))
  // Zone commencée mais pas finie (tranche coupée) : on la reprend.
  ?? ids.find((r, i) => i % nb === voie && existsSync(`data/import-${r}-reprise.json`));
process.stdout.write(id ?? '');
