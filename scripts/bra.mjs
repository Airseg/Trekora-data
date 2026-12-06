// Bulletins d'estimation du risque d'avalanche (BRA, Météo-France, Licence Ouverte 2.0).
// API publique « DonneesPubliquesBRA » (compte gratuit sur portail-api.meteofrance.fr, clé en secret METEOFRANCE_BRA_KEY).
// Sortie : data/bra.json = { maj, massifs: [{ id, nom, risque, maxi, alti?, bas?, haut?, evol?, pentes[], resume, stabilite, neige: { sud, nord }, date, valide, poly }] }
// L'app retrouve le massif d'une rando par point dans le polygone.
import { writeFileSync } from 'node:fs';

const CLE = process.env.METEOFRANCE_BRA_KEY;
const BASE = process.env.BRA_BASE ?? 'https://public-api.meteofrance.fr/public/DPBRA/v1';
if (!CLE) {
  console.log('Secret METEOFRANCE_BRA_KEY pas encore posé : rien à faire.');
  process.exit(0);
}
const entetes = { apikey: CLE, accept: '*/*' };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function lire(url, essais = 4) {
  for (let i = 1; ; i++) {
    const rep = await fetch(url, { headers: entetes });
    if (rep.ok) return rep.text();
    if (i >= essais || ![429, 500, 502, 503, 504].includes(rep.status)) throw new Error(`${rep.status} ${url}\n${(await rep.text()).slice(0, 300)}`);
    await pause(5000 * i);
  }
}

const attrs = (balise, xml) => {
  const m = xml.match(new RegExp(`<${balise}\\b([^>]*)/?>`));
  if (!m) return {};
  const o = {};
  for (const [, k, v] of m[1].matchAll(/(\w+)="([^"]*)"/g)) o[k] = v;
  return o;
};
const texte = (balise, xml) => {
  const m = xml.match(new RegExp(`<${balise}\\b[^>]*>([\\s\\S]*?)</${balise}>`));
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() : '';
};
const num = (x) => (x === undefined || x === '' || isNaN(+x) ? undefined : +x);

// Polygone simplifié (≈ 1 point tous les 600 m, 4 décimales) pour garder le fichier léger
function simplifier(anneau) {
  const out = [];
  let dernier = null;
  for (const [lon, lat] of anneau) {
    if (dernier && Math.hypot((lon - dernier[0]) * 0.7, lat - dernier[1]) < 0.0055) continue;
    dernier = [lon, lat];
    out.push([+lon.toFixed(4), +lat.toFixed(4)]);
  }
  return out.length >= 4 ? out : anneau.map(([a, b]) => [+a.toFixed(4), +b.toFixed(4)]);
}
const anneaux = (g) => (g?.type === 'Polygon' ? [g.coordinates[0]] : g?.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : []);

const liste = JSON.parse(await lire(`${BASE}/liste-massifs`));
const feats = liste.features ?? liste;
console.log(`${feats.length} massifs`);
const massifs = [];
for (const f of feats) {
  const p = f.properties ?? f;
  const id = p.code ?? p.id ?? p.Id;
  const nom = p.title ?? p.titre ?? p.nom ?? p.libelle ?? String(id);
  try {
    const xml = await lire(`${BASE}/massif/BRA?id-massif=${id}&format=xml`);
    const racine = attrs('BULLETINS_NEIGE_AVALANCHE', xml);
    const r = attrs('RISQUE', xml);
    const pente = attrs('PENTE', xml);
    const neige = attrs('ENNEIGEMENT', xml);
    massifs.push({
      id,
      nom,
      risque: num(r.RISQUE1),
      maxi: num(r.RISQUEMAXI) ?? num(r.RISQUE1),
      alti: num(r.ALTITUDE),
      bas: num(r.RISQUE1),
      haut: num(r.RISQUE2),
      evol: num(r.EVOLURISQUE1),
      pentes: Object.entries(pente).filter(([, v]) => v === 'true').map(([k]) => k),
      resume: texte('RESUME', xml),
      stabilite: texte('TEXTE', xml.match(/<STABILITE[\s\S]*?<\/STABILITE>/)?.[0] ?? '').slice(0, 900),
      neige: { sud: num(neige.LimiteSud), nord: num(neige.LimiteNord) },
      date: racine.DATEBULLETIN,
      valide: racine.DATEVALIDITE ?? racine.DATEECHEANCE,
      poly: anneaux(f.geometry).map(simplifier),
    });
  } catch (e) {
    console.log(`  ${nom} : ${e.message.split('\n')[0]}`);
  }
  await pause(700); // 100 requêtes / minute au plus
}
const avec = massifs.filter((m) => m.risque != null);
console.log(`${avec.length} bulletins lus sur ${feats.length}`);
if (!avec.length) {
  console.error('Aucun bulletin : hors saison ou API changée. Fichier non modifié.');
  process.exit(0);
}
writeFileSync('data/bra.json', JSON.stringify({ maj: new Date().toISOString(), source: 'Météo-France (BRA), Licence Ouverte 2.0', massifs }));
console.log('data/bra.json écrit');
