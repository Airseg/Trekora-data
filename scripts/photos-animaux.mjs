// Photos des fiches animaux de l'app : image principale des pages Wikipédia (fr et en),
// avec auteur et licence lus sur Commons. Sortie : data/animaux-photos.json (candidats à choisir).
import { writeFileSync } from 'node:fs';

const UA = 'Trekora/1.0 (+https://github.com/Airseg/Trekora-data)';
const ANIMAUX = {
  marmotte: ['Marmotte_des_Alpes', 'Alpine_marmot'], bouquetin: ['Bouquetin_des_Alpes', 'Alpine_ibex'],
  chamois: ['Chamois', 'Chamois'], isard: ['Isard', 'Pyrenean_chamois'], mouflon: ['Mouflon', 'Mouflon'],
  cerf: ['Cerf_élaphe', 'Red_deer'], chevreuil: ['Chevreuil_européen', 'Roe_deer'], sanglier: ['Sanglier', 'Wild_boar'],
  renard: ['Renard_roux', 'Red_fox'], ecureuil: ['Écureuil_roux', 'Red_squirrel'], lievre: ['Lièvre_variable', 'Mountain_hare'],
  aigle: ['Aigle_royal', 'Golden_eagle'], gypaete: ['Gypaète_barbu', 'Bearded_vulture'], vautour: ['Vautour_fauve', 'Griffon_vulture'],
  tetras: ['Tétras_lyre', 'Black_grouse'], lagopede: ['Lagopède_alpin', 'Rock_ptarmigan'], chocard: ['Chocard_à_bec_jaune', 'Alpine_chough'],
  salamandre: ['Salamandre_tachetée', 'Fire_salamander'],
};
const LIBRES = /^(CC BY(-SA)? \d|CC0|Public domain|PD|Domaine public|Etalab)/i;
const net = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const json = async (u) => { const r = await fetch(u, { headers: { 'User-Agent': UA } }); return r.ok ? r.json() : null; };

// Images de la page (toutes), pour avoir du choix si l'image principale ne convient pas
async function imagesPage(lang, titre) {
  const j = await json(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages|images&piprop=original&imlimit=40&redirects=1&titles=${encodeURIComponent(titre)}`);
  const p = Object.values(j?.query?.pages ?? {})[0] ?? {};
  const tete = p.original?.source ? decodeURIComponent(p.original.source.split('/').pop()) : null;
  const autres = (p.images ?? []).map((i) => i.title.replace(/^[^:]+:/, '')).filter((f) => /\.(jpe?g)$/i.test(f));
  return { tete, autres };
}

async function infos(fichiers) {
  const out = {};
  for (let i = 0; i < fichiers.length; i += 40) {
    const lot = fichiers.slice(i, i + 40).map((f) => 'File:' + f.replace(/_/g, ' ')).join('|');
    const j = await json(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=960&titles=${encodeURIComponent(lot)}`);
    for (const p of Object.values(j?.query?.pages ?? {})) {
      const ii = p.imageinfo?.[0]; if (!ii) continue;
      const m = ii.extmetadata ?? {};
      out[p.title.replace(/^File:/, '')] = {
        fichier: p.title.replace(/^File:/, ''), page: ii.descriptionurl, url: ii.thumburl, l: ii.width, h: ii.height,
        auteur: net(m.Artist?.value), licence: net(m.LicenseShortName?.value), licenceUrl: m.LicenseUrl?.value ?? '',
        desc: net(m.ImageDescription?.value).slice(0, 160),
      };
    }
  }
  return out;
}

const res = {};
for (const [id, [fr, en]] of Object.entries(ANIMAUX)) {
  const a = await imagesPage('fr', fr), b = await imagesPage('en', en);
  const noms = [...new Set([a.tete, b.tete, ...a.autres, ...b.autres].filter(Boolean).map((f) => f.replace(/_/g, ' ')))].slice(0, 30);
  const inf = await infos(noms);
  res[id] = { tete: [a.tete, b.tete].map((f) => f?.replace(/_/g, ' ')), candidats: noms.map((n) => inf[n]).filter((x) => x && LIBRES.test(x.licence) && x.l > x.h) };
  console.log(id, res[id].candidats.length);
}
writeFileSync('data/animaux-photos.json', JSON.stringify(res, null, 1));
