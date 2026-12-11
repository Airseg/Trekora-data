import { readFileSync } from 'node:fs';

// Photos refusées à la main par Romane (data/photos-refusees.json) : jamais remises, quelle que soit la source.
let REFUS = new Set();
try {
  REFUS = new Set(JSON.parse(readFileSync(new URL('../data/photos-refusees.json', import.meta.url), 'utf8')).photos);
} catch {}
/** Clé d'une photo : nom du fichier Commons (sans « 1280px- »), ou « mly:<id> » / « pan:<id> » déjà formé. */
export function clePhoto(urlOuCle = '') {
  const s = String(urlOuCle);
  if (/^(mly|pan):/.test(s)) return s;
  const nom = s.split('?')[0].split('/').pop();
  let d;
  try { d = decodeURIComponent(nom); } catch { d = nom; }
  return d.replace(/^File:/, '').replace(/^\d+px-/, '').replace(/ /g, '_');
}
export const refusee = (urlOuCle) => REFUS.has(clePhoto(urlOuCle));

// Ce que Romane a refusé le 11 déc. : noir et blanc, dessins, documents, photos 360°, vieilles photos,
// gros plans (pierres, bornes, pancartes, fleurs), bateaux, gens.
const REFUS_11DEC = /\b(noir et blanc|black and white|black[- ]?white|b ?& ?w|n ?& ?b|monochrome|sepia|s[ée]pia|bw|nb|dessin|drawing|sketch|croquis|illustration|aquarelle|watercolou?r|lithographie|gravure|engraving|document|archives?|manuscrit|manuscript|brevet|patent|scan|scann[ée]e?|page|livre|book|journal|newspaper|carte ancienne|plan ancien|360|360°|sph[ée]rique|spherical|equirectangular|[ée]quirectangulaire|photosphere|photo ?sph[èe]re|insta360|ricoh theta|little planet|petite plan[èe]te|fisheye|fish[- ]eye|infrared|infrarouge|stone|stein|rocher grav[ée]|grenzstein|borne|boundary stone|marker|milestone|calvaire|wegkreuz|four [àa] pain|lavoir|bateau|boat|ship|navire|voilier|sailboat|yacht|ferry|barque|kayak|p[ée]niche|harbou?r|marina|people|child|children|kids|randonneurs|hikers?|grimpeur|climber|escalade|climbing|alpiniste|famille|amis|friends|team|[ée]quipe|bisons?|mus[ée]e|exposition|vieille photo|old photo|ancienne photo|vintage|histori(que|cal))\b/i;
const REFUS_11DEC_CAT = /(Black and white|Monochrome|Sepia|Drawings|Sketches|Illustrations|Watercolou?r|Documents|Archives|Manuscripts|Patents|Scanned|Books|Newspapers|360° panoramas|Spherical panoramas|Equirectangular|Fisheye|Infrared|Stones|Boundary stones|Boundary markers|Milestones|Wayside crosses|Calvaries|Crosses|Fountains|Bread ovens|Lavoirs|Boats|Ships|Sailboats|Ferries|Harbors|Harbours|Ports|Marinas|Hikers|Climbers|Rock climbing|Men |Women |Children|Bison|Historical images|Old photographs|Photographs by decade|19\d\ds photographs|Geology|Rocks|Minerals|Petrography|Fossils)/i;

/** Vrai pour ce que Romane a refusé (11 déc.) : à écarter dans toutes les galeries. */
export function refusParTitre(titre = '', categories = []) {
  const t = decoder(titre).replace(/^File:/, '').replace(/[_-]/g, ' ').replace(/\.[a-z]+$/i, '');
  if (REFUS_11DEC.test(t)) return true;
  return categories.some((c) => REFUS_11DEC_CAT.test(String(c?.title ?? c)));
}

// Tri des photos Wikimedia Commons : on écarte celles qui ne montrent pas le chemin vu par un randonneur
// (vues de l'espace, satellite, aérien, cartes, cartes postales, tableaux, musées, intérieurs, portraits…).
const MOTS = /\b(iss\d*|sts\d*|nasa|esa|view of (earth|france|switzerland|italy|the alps)|earth from|satellite|sentinel[- ]?\d?|landsat|copernicus|astronaut|orbit(al)?|from space|space station|aerial|a[ée]rien(ne)?|drone|dji|carte postale|postcard|lithograph|gravure|engraving|painting|tableau|peinture|mus[ée]e|museum|exhibition|exposition|int[ée]rieur|interior|portrait|selfie|logo|blason|coat of arms|map|carte|plan|panneau|sign|plaque|diagram|sch[ée]ma|profil|topo|gpx|cadastre|bus|train|gare|voiture|car|parking|autoroute|vitrail|stained)\b/i;
const CATEGORIES = /(ISS|International Space Station|Space Shuttle|Photographs taken from|Images from space|Satellite|Sentinel|Landsat|Aerial photograph|Aerial views|Drone|Maps? of|Postcards|Paintings|Museum|Interiors|Portraits|People of|Logos|Coats of arms|Signs|Information boards|Vehicles|Automobiles|Trains|Buses|Stained glass)/i;

// Titre lisible, même s'il contient un « % » isolé (decodeURIComponent plante dessus)
const decoder = (x) => {
  try {
    return decodeURIComponent(String(x));
  } catch {
    return String(x);
  }
};

// Rien à voir avec une rando (Romane, 7 déc. : match de basket, charrette, photos prises de la route) :
// sport, véhicules, routes, bâtiments de village, fêtes…
const HORS_RANDO = /\b(basket(ball)?|pallacanestro|baloncesto|football|foot|rugby|tennis|handball|volley(ball)?|p[ée]tanque|match|tournoi|tournament|stade|stadium|stadio|gymnase|omnisports?|complexe sportif|terrain de sport|wintersport|bobsleigh|jeux olympiques|olympic|playboating|kayak|canoë|canoe|rafting|motor ?boat|bateau|charrette|carriole|chariot|cart|wagon|attelage|cal[èe]che|tracteur|tractor|camion|truck|autocars?|car postal|bus|v[ée]lo|cycliste?s?|cyclists?|cycling|bike|vtt|moto(s|cyclette)?|motorcycle|rallye|rally|course|race|marathon|voiture|automobile|parking|aire de service|service area|motorway|autoroute|station[- ]service|route de|route du|route des|route vers|depuis la route|from (the )?road|road to|country road|rue|ruelle|street|place de la mairie|mairie|town hall|[ée]cole|school|coll[èe]ge|biblioth[èe]que|bo[iî]te [àa] livres|salle des f[êe]tes|f[êe]te|festival|concert|march[ée] de|market|restaurant|h[ôo]tel|magasin|shop|boutique|lavoir|cimeti[èe]re|cemetery|monument aux morts|war memorial|travaux|chantier|construction|usine|factory|station de ski|ski resort|domaine skiable|laverie|lavomatic|laundry|laundromat|highway|motorway|avion|airplane|aircraft|a[ée]roport|airport|a[ée]rodrome|planeur|glider|h[ée]licopt[èe]re|helicopter|maison|house|villa|immeuble|b[aâ]timent|building|lotissement|hangar|garage|gare|pont routier|rond[- ]point|roundabout|camping|caravane|mobil[- ]home|piscine|swimming|r[ée]sidence|appartement|apartment|[ée]glise int[ée]rieur|mariage|wedding|manifestation|c[ée]r[ée]monie|ceremony|inauguration|visite officielle|[ée]lus|maire)\b/i;
const HORS_RANDO_CAT = /(Ski resorts|Ski stations|Ski lifts|Laundromats|Laundries|Highways|Motorways|Aircraft|Airplanes|Airports|Aerodromes|Helicopters|Houses|Buildings|Residential buildings|Apartment buildings|Hangars|Garages|Camping|Swimming pools|Hospitals|Weddings|Ceremonies|Groups of people|People with|Basketball|Football|Rugby|Tennis|Sports? (venues|events|fields|teams)|Stadiums|Cycling|Bicycles|Motorcycles|Carts|Wagons|Horse-drawn vehicles|Tractors|Trucks|Buses|Cars in|Automobiles|Roads in|Streets in|Town halls|Mairies|Schools|Libraries|Book boxes|Festivals|Markets|Restaurants|Hotels|Shops|Cemeteries|War memorials|Construction)/i;
const ROUTE_RANDO = /\b(hiking|footpath|sentier|trail|GR ?\d+|chemin)\b/i;

/** Vrai si la photo n'a rien à voir avec une rando (sport, véhicule, route, village…). */
export function horsRando(titre = '', categories = []) {
  const t = decoder(titre).replace(/^File:/, '').replace(/[_-]/g, ' ');
  if (/\b(refuge|cabane|chalet d.alpage|sentier)\b/i.test(t) && !/\b(ski|voiture|bus|avion|camping)\b/i.test(t)) return categories.some((c) => HORS_RANDO_CAT.test(String(c?.title ?? c)));
  if (HORS_RANDO.test(t) && !(/\b(route|road|rue)\b/i.test(t) && ROUTE_RANDO.test(t) && !/\b(cycl|v[ée]lo|voiture|bus)/i.test(t))) return true;
  return categories.some((c) => HORS_RANDO_CAT.test(String(c?.title ?? c)));
}

/** Vrai si la photo doit être écartée. titre = nom du fichier, auteur = texte, categories = noms de catégories Commons. */
export function photoDouteuse(titre = '', auteur = '', categories = []) {
  const t = decoder(titre).replace(/[_-]/g, ' ');
  if (MOTS.test(t) || /\.(svg|png|gif|tiff?)$/i.test(t)) return true;
  if (refusee(titre) || refusParTitre(titre, categories)) return true;
  if (horsRando(titre, categories)) return true;
  if (/nasa|space center|esa\b|earth science|remote sensing|astronaut/i.test(auteur)) return true;
  return categories.some((c) => CATEGORIES.test(String(c?.title ?? c)));
}

// Ce que Romane ne veut pas dans une galerie : gros plans (fleurs, insectes, champignons, animaux), objets
// (piolet, matériel, nourriture), gens, panneaux, intérieurs. On veut des PAYSAGES vus du chemin.
const PAS_PAYSAGE_TITRE = /\b(ski|skieurs?|skiing|piste|pistes|lift|t[ée]l[ée]si[èe]ge|t[ée]l[ée]ski|t[ée]l[ée]cabine|remont[ée]es? m[ée]caniques?|paradiski|snowboard|colonne lumineuse|sun ?pillar|halo|fleur|flower|flor|blume|orchid|orchis|gentian|gentiane|edelweiss|rhododendron|lys|lily|campanul|primula|primev|saxifrag|anemone|an[ée]mone|silene|trolle|pulsatill|arnica|sedum|lichen|mousse|moss|fern|foug[èe]re|champignon|mushroom|fungi|fungus|bolet|insect|insecte|papillon|butterfly|moth|bee|abeille|beetle|col[ée]opt|araign|spider|libellule|dragonfly|chenille|caterpillar|oiseau|bird|lizard|l[ée]zard|serpent|snake|vip[èe]re|grenouille|frog|crapaud|piolet|ice ?axe|crampon|sac [àa] dos|backpack|chaussure|boot|tente|tent|repas|food|sandwich|selfie|portrait|famille|family|groupe|group|people|personnes|randonneurs posant|chien|dog|cheval|horse|vache|cow|mouton|sheep|ch[èe]vre|goat|int[ée]rieur|interior|plaque|panneau|sign|balisage|borne|statue|tombe|grave|graffiti|macro|close[- ]?up|gros plan|d[ée]tail|detail|feuille|leaf|leaves|bark|[ée]corce|cone|graine|seed|baie|berry)\b/i;
const PAS_PAYSAGE_CAT = /(Ski areas|Ski resorts|Ski lifts|Skiing|Ski runs|Ski slopes|Chairlifts|Atmospheric optical phenomena|Halos|Sun pillars|Flora of|Flowers|Plants|Plantae|Fungi|Mushrooms|Lichens|Mosses|Insects|Lepidoptera|Butterflies|Hymenoptera|Coleoptera|Araneae|Birds|Aves|Mammals|Reptiles|Amphibians|Animals|Taxon|Macro photographs|Close-up|Ice axes|Mountaineering equipment|Food|People|Portraits|Selfies|Dogs|Horses|Cattle|Sheep|Goats|Signs|Information boards|Signposts|Statues|Graves|Interiors|Leaves|Bark|Cones|Seeds|Fruits)/i;
const LIEU = /\b(lac|lake|mont|col|pic|pointe|t[êe]te|aiguille|dent|roc|rocher|vall[ée]e|valley|glacier|refuge|chalet|cascade|gorges?|combe|cr[êe]te|plateau|alpage|sommet|massif|parc|r[ée]serve)\b/i;

// Nom latin d'espèce en tête du titre (photo d'une plante ou d'un animal précis, souvent en gros plan)
const NOM_LATIN = /^(?!(?:Partial|Panorama|Vista|View|Vue|Sunset|Sunrise|Lake|Lago|Lac|Mont|Monte|Col|Pic|Pointe)\b)[A-Z][a-z]{2,} (?!panorama|vista|veduta|aurora|area|zona|types|views)(?:[Ss]pp?\.?|[a-z]{3,}(?:a|ae|i|um|us|is|es|ex|ix|ens|ans))\.? (?:at|in|near|on|au|à|dans|sur|from|\(|\d)/;

/** Vrai si la photo n'est pas un paysage (gros plan, objet, personnes, panneau…). */
export function pasUnPaysage(titre = '', categories = []) {
  const t = decoder(titre).replace(/[_-]/g, ' ');
  if (PAS_PAYSAGE_TITRE.test(t)) return true;
  if (horsRando(titre, categories)) return true;
  if (NOM_LATIN.test(t.replace(/^File:/, ''))) return true; // « Stachys sylvatica at Lac des Plagnes », « Rumex sp. at… »
  for (const c of categories) {
    const nom = String(c?.title ?? c).replace(/^Category:/, '');
    if (PAS_PAYSAGE_CAT.test(nom)) return true;
    // Catégorie d'espèce (nom latin « Genre espèce ») : photo de plante ou d'animal
    if (/^[A-Z][a-z]+ [a-z]{3,}( [a-z]+)?$/.test(nom) && !LIEU.test(nom)) return true;
  }
  return false;
}
