// Écrit data/compteurs.json : combien de randos il y a dans chaque zone, en tout et pour chaque
// tuile « Tu as envie de… » de l'app (lac, montagne, bivouac…). L'app affiche ainsi le vrai nombre
// de randos recensées en France, sans tout télécharger, et sait quelles zones ouvrir pour une envie.
// Usage : node scripts/compteurs.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const DOSSIER = process.env.DOSSIER || 'data';

// Mêmes règles de niveau que l'app (src/data/randos.ts : niveauOfficiel).
const ORDRE = ['balade', 'facile', 'moyen', 'difficile', 'expert'];
const SEUILS = [6, 12, 20, 34];
const jours = (r) => (r.type === 'journee' ? 1 : (r.jours ?? (r.type === 'bivouac' ? 2 : 1)));
const plusDur = (a, b) => (b && ORDRE.indexOf(b) > ORDRE.indexOf(a) ? b : a);
function niveauEffort(r) {
  const j = jours(r);
  const e = (r.km + r.dPlus / 100 + (r.dMoins ?? r.dPlus) / 200) / j;
  let n = SEUILS.findIndex((s) => e < s);
  if (n < 0) n = 4;
  if (r.km > 0 && r.dPlus / j / (r.km / j) > 180 && n < 4) n += 1;
  return ORDRE[n];
}
function niveauTerrain(effort, t) {
  if (!t) return null;
  const i = ORDRE.indexOf(effort);
  if (t >= 6) return 'expert';
  if (t >= 5) return i >= 3 ? 'expert' : 'difficile';
  if (t >= 4) return 'difficile';
  if (t >= 3) return 'moyen';
  return null;
}
function niveauDuree(r) {
  if (r.type !== 'trek' || !r.jours) return null;
  if (r.jours >= 5) return r.dPlus >= 2500 ? 'expert' : 'difficile';
  if (r.jours >= 3) return r.dPlus >= 2500 ? 'difficile' : 'moyen';
  return null;
}
function niveau(r) {
  const effort = niveauEffort(r);
  const parTerrain = niveauTerrain(effort, r.terrain) ?? (r.effort && r.effort !== r.niveau ? r.niveau : null);
  return plusDur(plusDur(effort, parTerrain), niveauDuree(r));
}

// Mêmes tests que les tuiles de l'app (src/data/tuiles.ts).
const TUILES = {
  lac: (r) => r.envies?.includes('lac'),
  sommet: (r) => r.envies?.includes('sommet'),
  foret: (r) => r.envies?.includes('foret'),
  cascade: (r) => r.envies?.includes('cascade'),
  bivouac: (r) => r.type === 'bivouac' || r.bivouac === true,
  trek: (r) => r.type === 'trek',
  montagne: (r) => r.envies?.includes('montagne'),
  ruisseau: (r) => r.envies?.includes('ruisseau'),
  gorges: (r) => r.envies?.includes('gorges'),
  famille: (r) => r.enfants === true,
  facile: (r) => ['balade', 'facile'].includes(niveau(r)),
  boucle: (r) => !!r.boucle,
  bus: (r) => r.transports === true,
  chiens: (r) => r.chiens === true,
};

const zones = {};
const total = { n: 0, t: Object.fromEntries(Object.keys(TUILES).map((k) => [k, 0])) };
for (const f of readdirSync(DOSSIER).filter((x) => /^randos-.+\.json$/.test(x)).sort()) {
  const liste = JSON.parse(readFileSync(`${DOSSIER}/${f}`, 'utf8')).filter((r) => r?.trace?.length);
  const t = {};
  for (const [cle, test] of Object.entries(TUILES)) {
    const n = liste.filter(test).length;
    if (n) t[cle] = n;
    total.t[cle] += n;
  }
  zones[f.slice(7, -5)] = { n: liste.length, t };
  total.n += liste.length;
}
writeFileSync(`${DOSSIER}/compteurs.json`, JSON.stringify({ maj: new Date().toISOString().slice(0, 10), total, zones }) + '\n');
console.log(Object.keys(zones).length, 'zones', total);
