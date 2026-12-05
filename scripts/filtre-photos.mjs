// Tri des photos Wikimedia Commons : on écarte celles qui ne montrent pas le chemin vu par un randonneur
// (vues de l'espace, satellite, aérien, cartes, cartes postales, tableaux, musées, intérieurs, portraits…).
const MOTS = /\b(iss\d*|sts\d*|nasa|esa|view of (earth|france|switzerland|italy|the alps)|earth from|satellite|sentinel[- ]?\d?|landsat|copernicus|astronaut|orbit(al)?|from space|space station|aerial|a[ée]rien(ne)?|drone|dji|carte postale|postcard|lithograph|gravure|engraving|painting|tableau|peinture|mus[ée]e|museum|exhibition|exposition|int[ée]rieur|interior|portrait|selfie|logo|blason|coat of arms|map|carte|plan|panneau|sign|plaque|diagram|sch[ée]ma|profil|topo|gpx|cadastre|bus|train|gare|voiture|car|parking|autoroute|vitrail|stained)\b/i;
const CATEGORIES = /(ISS|International Space Station|Space Shuttle|Photographs taken from|Images from space|Satellite|Sentinel|Landsat|Aerial photograph|Aerial views|Drone|Maps? of|Postcards|Paintings|Museum|Interiors|Portraits|People of|Logos|Coats of arms|Signs|Information boards|Vehicles|Automobiles|Trains|Buses|Stained glass)/i;

/** Vrai si la photo doit être écartée. titre = nom du fichier, auteur = texte, categories = noms de catégories Commons. */
export function photoDouteuse(titre = '', auteur = '', categories = []) {
  const t = decodeURIComponent(String(titre)).replace(/[_-]/g, ' ');
  if (MOTS.test(t) || /\.(svg|png|gif|tiff?)$/i.test(t)) return true;
  if (/nasa|space center|esa\b|earth science|remote sensing|astronaut/i.test(auteur)) return true;
  return categories.some((c) => CATEGORIES.test(String(c?.title ?? c)));
}
