// Photos des fiches animaux de l'app TREKORA : une photo libre choisie par animal (Wikimedia Commons),
// téléchargée en 960 px sans retouche, avec auteur et licence. Sortie : data/animaux/<id>.jpg + data/animaux/credits.json
import { mkdirSync, writeFileSync } from 'node:fs';

const UA = 'Trekora/1.0 (+https://github.com/Airseg/Trekora-data)';
const CHOIX = {
  marmotte: '071 Wild marmot at Grand Muveran Nature Reserve Photo by Giles Laurent.jpg',
  bouquetin: '002 Wild Alpine Ibex Swiss Alps and Creux du Van Photo by Giles Laurent.jpg',
  chamois: '064 Wild Chamois Parc régional Chasseral Photo by Giles Laurent.jpg',
  isard: 'Rupicapra pyrenaica.jpg',
  mouflon: 'Troupeau mouflons Alpes.jpg',
  cerf: '014 Wild Red Deer Switzerland Photo by Giles Laurent.jpg',
  chevreuil: 'Chevreuil Capreolus capreolus (France).jpg',
  sanglier: 'Bachyně.jpg',
  renard: 'Portrait of a red fox in Rautas fjällurskog (4×3).jpg',
  ecureuil: 'Eichhörnchen Düsseldorf Hofgarten edit.jpg',
  lievre: 'Lepus timidus - Евгений Егорейченков - 96446302.jpeg',
  aigle: '001 Wild Golden Eagle and Majinghorn Pfyn-Finges Photo by Giles Laurent.jpg',
  gypaete: '023 Wild Bearded Vulture Switzerland Pfyn-Finges Photo by Giles Laurent.jpg',
  vautour: 'Gyps fulvus 1 Luc Viatour.jpg',
  tetras: 'Flickr - Rainbirder - Black Grouse (Tetrao tetrix) Male.jpg',
  lagopede: 'Rock Ptarmigan (Lagopus Muta).jpg',
  chocard: 'Chocard à bec jaune.jpg',
  salamandre: 'Fire Salamander (Salamandra salamandra) (13532310553).jpg',
};
const LIBRES = /^(CC BY(-SA)? \d|CC0|Public domain|PD|Domaine public|Etalab)/i;
const net = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync('data/animaux', { recursive: true });
const credits = {};
for (const [id, fichier] of Object.entries(CHOIX)) {
  const r = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=960&titles=${encodeURIComponent('File:' + fichier)}`, { headers: { 'User-Agent': UA } });
  const p = Object.values((await r.json()).query.pages)[0];
  const ii = p.imageinfo?.[0];
  if (!ii) { console.log('ABSENT', id, fichier); continue; }
  const m = ii.extmetadata ?? {};
  const licence = net(m.LicenseShortName?.value);
  if (!LIBRES.test(licence)) { console.log('LICENCE', id, licence); continue; }
  const url = ii.width > 960 ? ii.thumburl.replace(/\?.*$/, '') : ii.url;
  let img = null;
  for (let i = 0; i < 5 && !img; i++) {
    const x = await fetch(url, { headers: { 'User-Agent': UA } });
    if (x.ok) img = Buffer.from(await x.arrayBuffer()); else { console.log(id, x.status); await attendre(3000 * (i + 1)); }
  }
  if (!img) continue;
  writeFileSync(`data/animaux/${id}.jpg`, img);
  credits[id] = { fichier: p.title.replace(/^File:/, ''), page: ii.descriptionurl, auteur: net(m.Artist?.value), licence, l: ii.thumbwidth ?? ii.width, h: ii.thumbheight ?? ii.height };
  console.log(id, licence, credits[id].auteur, img.length);
  await attendre(800);
}
writeFileSync('data/animaux/credits.json', JSON.stringify(credits, null, 1));
