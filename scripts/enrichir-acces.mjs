// Ajoute aux randos importées : comment y aller (arrêts de bus / gares et lignes, parking le plus proche)
// et les règles pour les chiens (cœur de parc national, réserve naturelle, panneau « dog » d'OSM).
// Usage : node scripts/enrichir-acces.mjs grenoble
// Données © contributeurs OpenStreetMap (ODbL).

import { readFile, writeFile } from 'node:fs/promises';

const regionId = process.argv[2] ?? 'grenoble';
const fichier = `${process.env.DOSSIER ?? 'assets/data'}/randos-${regionId}.json`;
const UA = 'Trekora-import/0.1 (open data hiking app)';
// OVERPASS_URL : serveur Overpass local (extraits Geofabrik, voir import-france.yml), sinon serveurs publics
const OVERPASS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(query) {
  for (let essai = 0; essai < 12; essai++) {
    const url = OVERPASS[essai % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      const texte = await res.text();
      if (res.ok && texte.trimStart().startsWith('{')) return JSON.parse(texte).elements;
      console.warn(`Overpass ${url} : HTTP ${res.status} ${texte.slice(0, 120).replace(/\s+/g, ' ')}`);
    } catch (e) {
      console.warn(`Overpass ${url} : ${e.message}`);
    }
    await sleep(10000 * Math.min(essai + 1, 6));
  }
  throw new Error('Overpass indisponible');
}

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const pos = (e) => (e.center ? [e.center.lat, e.center.lon] : [e.lat, e.lon]);
const arrondi = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];

// Zones protégées : chargées une seule fois (contours), puis test « point dans le polygone » en local.
// Cœur de parc national = chiens interdits ; réserve naturelle = règles à vérifier.
function dansAnneau(p, anneau) {
  let dedans = false;
  for (let i = 0, j = anneau.length - 1; i < anneau.length; j = i++) {
    const [yi, xi] = anneau[i];
    const [yj, xj] = anneau[j];
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) dedans = !dedans;
  }
  return dedans;
}

// Relie les morceaux de contour (ways) en anneaux fermés.
function anneaux(morceaux) {
  const restants = morceaux.map((m) => [...m]);
  const out = [];
  while (restants.length) {
    let a = restants.shift();
    let ferme = false;
    for (let garde = 0; garde < 5000 && !ferme; garde++) {
      const fin = a.at(-1);
      if (a.length > 3 && fin[0] === a[0][0] && fin[1] === a[0][1]) { ferme = true; break; }
      const i = restants.findIndex((m) => (m[0][0] === fin[0] && m[0][1] === fin[1]) || (m.at(-1)[0] === fin[0] && m.at(-1)[1] === fin[1]));
      if (i < 0) break;
      const m = restants.splice(i, 1)[0];
      a = a.concat(m[0][0] === fin[0] && m[0][1] === fin[1] ? m.slice(1) : m.reverse().slice(1));
    }
    if (a.length > 3) out.push(a);
  }
  return out;
}

async function chargerZones(BB) {
  let els = [];
  try {
    els = await overpass(`[out:json][timeout:300];(
      relation["boundary"="national_park"](${BB});
      relation["leisure"="nature_reserve"](${BB});
      way["leisure"="nature_reserve"](${BB});
      relation["boundary"="protected_area"]["protect_class"~"^(1|1a|1b|2|4)$"](${BB});
      way["boundary"="protected_area"]["protect_class"~"^(1|1a|1b|2|4)$"](${BB});
    );out geom;`);
  } catch (e) {
    console.warn(`Zones protégées indisponibles : ${e.message}`);
    return null;
  }
  const zones = [];
  for (const e of els) {
    const t = e.tags ?? {};
    const nom = t.name ?? '';
    if (/adhésion/i.test(nom)) continue;
    const parc = t.boundary === 'national_park' || /^parc national/i.test(nom) || t.protect_class === '2';
    const genre = parc ? 'parc' : 'reserve';
    const morceaux =
      e.type === 'way'
        ? [e.geometry.map((g) => [g.lat, g.lon])]
        : (e.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.map((g) => [g.lat, g.lon]));
    const rings = anneaux(morceaux);
    if (rings.length) zones.push({ genre, nom: nom || (parc ? 'parc national' : 'réserve naturelle'), rings });
  }
  console.log(`${zones.length} zones protégées (${zones.filter((z) => z.genre === 'parc').length} parcs nationaux)`);
  return zones;
}

function zoneTraversee(zones, points) {
  const touchees = zones.filter((z) => points.some((p) => z.rings.some((r) => dansAnneau(p, r))));
  return touchees.find((z) => z.genre === 'parc') ?? touchees.find((z) => z.genre === 'reserve') ?? null;
}

async function main() {
  const randos = JSON.parse(await readFile(fichier, 'utf8'));
  const departs = randos.map((r) => r.trace[0]);
  const s = Math.min(...departs.map((p) => p[0])) - 0.03;
  const n = Math.max(...departs.map((p) => p[0])) + 0.03;
  const w = Math.min(...departs.map((p) => p[1])) - 0.04;
  const e = Math.max(...departs.map((p) => p[1])) + 0.04;
  const BB = [s, w, n, e].map((x) => x.toFixed(4)).join(',');
  console.log(`${randos.length} randos, zone ${BB}`);

  // Arrêts, gares, et lignes qui les desservent.
  const els = await overpass(`[out:json][timeout:300];
    (node["highway"="bus_stop"](${BB});node["public_transport"="platform"](${BB});node["railway"~"^(station|halt|tram_stop)$"](${BB});)->.s;
    .s out body;
    rel(bn.s)["route"~"^(bus|coach|train|tram|share_taxi)$"];out body;`);
  await sleep(3000);
  const arrets = els.filter((x) => x.type === 'node');
  const lignesDe = new Map();
  for (const r of els.filter((x) => x.type === 'relation')) {
    const t = r.tags ?? {};
    const nom = [t.ref, t.network ?? t.operator].filter(Boolean).join(' · ') || t.name;
    if (!nom) continue;
    for (const m of r.members ?? []) {
      if (m.type !== 'node') continue;
      const l = lignesDe.get(m.ref) ?? new Set();
      l.add(nom);
      lignesDe.set(m.ref, l);
    }
  }
  console.log(`${arrets.length} arrêts, ${lignesDe.size} reliés à une ligne connue`);

  const parkings = await overpass(`[out:json][timeout:300];nwr["amenity"="parking"]["access"!~"^(private|no|customers|permissive_customers)$"](${BB});out center tags;`);
  await sleep(3000);
  console.log(`${parkings.length} parkings`);

  // Tags « dog » des itinéraires OSM.
  const ids = randos.map((r) => /^osm-(\d+)$/.exec(r.id)?.[1]).filter(Boolean);
  const tagsRel = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const rels = await overpass(`[out:json][timeout:120];rel(id:${ids.slice(i, i + 200).join(',')});out tags;`);
    for (const r of rels) tagsRel.set(`osm-${r.id}`, r.tags ?? {});
    await sleep(2000);
  }

  const zones = await chargerZones(BB);

  let nbTransports = 0;
  let nbParking = 0;
  let nbChiens = 0;
  for (const [i, r] of randos.entries()) {
    const d0 = r.trace[0];

    // Transports : jusqu'à 2 arrêts à moins de 1 km (noms différents), les plus proches d'abord.
    const proches = arrets
      .map((a) => ({ a, d: dist(d0, pos(a)) }))
      .filter((x) => x.d <= 1000)
      .sort((x, y) => x.d - y.d);
    const choisis = [];
    for (const { a, d } of proches) {
      const t = a.tags ?? {};
      const nom = t.name ?? t['name:fr'];
      if (!nom || choisis.some((c) => c.nom === nom)) continue;
      const mode = t.railway === 'station' || t.railway === 'halt' || t.train === 'yes' ? 'train' : t.railway === 'tram_stop' || t.tram === 'yes' ? 'tram' : 'bus';
      const lignes = [...(lignesDe.get(a.id) ?? [])];
      if (!lignes.length && t.route_ref) lignes.push(...t.route_ref.split(/[;,]\s*/).map((x) => (t.network ? `${x} · ${t.network}` : x)));
      choisis.push({ nom, mode, d: Math.round(d / 10) * 10, p: arrondi(pos(a)), ...(lignes.length ? { lignes: lignes.slice(0, 4) } : {}) });
      if (choisis.length === 2) break;
    }

    // Parking le plus proche (2 km max).
    let parking = null;
    for (const pk of parkings) {
      const d = dist(d0, pos(pk));
      if (d <= 2000 && (!parking || d < parking.d)) {
        const t = pk.tags ?? {};
        parking = {
          d: Math.round(d / 10) * 10,
          p: arrondi(pos(pk)),
          ...(t.name ? { nom: t.name } : {}),
          ...(t.capacity && /^\d+$/.test(t.capacity) ? { places: +t.capacity } : {}),
          ...(t.fee === 'yes' ? { payant: true } : t.fee === 'no' ? { payant: false } : {}),
        };
      }
    }

    r.acces = { ...(choisis.length ? { arrets: choisis } : {}), ...(parking ? { parking } : {}) };
    r.transports = choisis.some((c) => c.d <= 500);
    if (r.transports) nbTransports++;
    if (parking) nbParking++;

    // Chiens : panneau OSM d'abord, puis zones protégées (départ, quart, milieu, trois quarts du tracé).
    const tg = tagsRel.get(r.id) ?? {};
    const pts = r.trace.filter((_, k) => k % 3 === 0);
    const zone = zones ? zoneTraversee(zones, pts) : null;
    if (!zones && tg.dog !== 'no' && tg.dog !== 'leashed') {
      // zones inconnues cette fois : on garde ce qu'on savait
    } else if (tg.dog === 'no' || zone?.genre === 'parc') {
      r.chiens = false;
      r.chiensInfo = zone?.genre === 'parc' ? { raison: 'parc', zone: zone.nom } : { raison: 'panneau' };
      nbChiens++;
    } else if (zone?.genre === 'reserve') {
      delete r.chiens; // règles propres à chaque réserve : à vérifier
      r.chiensInfo = { raison: 'reserve', zone: zone.nom };
    } else if (tg.dog === 'leashed') {
      r.chiens = true;
      r.chiensInfo = { raison: 'laisse' };
    } else {
      r.chiens = true;
      r.chiensInfo = { raison: 'libre' };
    }
    if ((i + 1) % 10 === 0) console.log(`${i + 1}/${randos.length} randos enrichies`);
  }

  await writeFile(fichier, JSON.stringify(randos));
  console.log(`Fini : ${nbTransports} accessibles en transports, ${nbParking} avec parking, ${nbChiens} interdites aux chiens.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
