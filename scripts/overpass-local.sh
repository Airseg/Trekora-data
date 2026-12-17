#!/usr/bin/env bash
# Monte un serveur Overpass local sur une zone (extraits Geofabrik / openstreetmap.fr) et écrit OVERPASS_URL dans $GITHUB_ENV.
# Usage : bash scripts/overpass-local.sh <zone>   (même procédure que l'étape « Serveur Overpass local » d'import-france.yml)
set -e
sudo apt-get update -qq && sudo apt-get install -y -qq osmium-tool > /dev/null
node scripts/geofabrik.mjs "$1" > /tmp/geofabrik.txt
cat /tmp/geofabrik.txt
BBOX=$(grep '^BBOX ' /tmp/geofabrik.txt | cut -d' ' -f2)
mkdir -p /tmp/osm /tmp/ovdb
i=0
for u in $(grep -v '^BBOX ' /tmp/geofabrik.txt); do
  i=$((i+1))
  # « a|b » : essayer a puis b ; « x+y » : télécharger x et y. Un extrait introuvable ne bloque pas tout.
  ok=0
  for choix in $(echo "$u" | tr '|' ' '); do
    n=0; reussi=1
    for v in $(echo "$choix" | tr '+' ' '); do
      n=$((n+1))
      if curl -sSfL --retry 6 --retry-delay 60 --retry-connrefused -A "Trekora-data (github.com/Airseg/Trekora-data)" -o /tmp/osm/region.osm.pbf "$v"; then
        osmium extract -b "$BBOX" -s smart --overwrite -o "/tmp/osm/part$i-$n.osm.pbf" /tmp/osm/region.osm.pbf
        rm /tmp/osm/region.osm.pbf
      else
        echo "Introuvable : $v"; reussi=0
      fi
    done
    [ "$reussi" = 1 ] && { ok=1; break; }
  done
  [ "$ok" = 1 ] || echo "::warning::Aucun extrait pour : $u"
done
osmium merge --overwrite -o /tmp/osm/zone.osm.pbf /tmp/osm/part*.osm.pbf
osmium fileinfo -e /tmp/osm/zone.osm.pbf | grep -E "Number of (nodes|ways|relations)" || true
osmium cat --overwrite -o /tmp/ovdb/zone.osm.bz2 /tmp/osm/zone.osm.pbf
rm -rf /tmp/osm
docker run -d --name overpass -p 12345:80 -v /tmp/ovdb:/db \
  -e OVERPASS_MODE=init -e OVERPASS_META=no -e OVERPASS_PLANET_URL=file:///db/zone.osm.bz2 \
  -e OVERPASS_USE_AREAS=false -e OVERPASS_STOP_AFTER_INIT=false -e OVERPASS_ALLOW_DUPLICATE_QUERIES=yes \
  -e OVERPASS_RATE_LIMIT=64 -e OVERPASS_SPACE=6000000000 -e OVERPASS_TIME=100000 -e OVERPASS_MAX_TIMEOUT=3600s \
  wiktorn/overpass-api
# Attendre que la base soit prête (indexation de la zone)
for k in $(seq 1 240); do
  if curl -sf -m 30 'http://localhost:12345/api/interpreter?data=%5Bout%3Ajson%5D%3Bnode%5B%22natural%22%3D%22peak%22%5D(41,-5,51,10)%3Bout%20count%3B' -o /tmp/ov.json; then
    echo "Overpass local prêt après $((k*15)) s"; cat /tmp/ov.json 2>/dev/null | head -c 300; echo
    echo "OVERPASS_URL=http://localhost:12345/api/interpreter" >> "$GITHUB_ENV"
    exit 0
  fi
  sleep 15
done
docker logs --tail 50 overpass
echo "Overpass local pas prêt : on garde les serveurs publics"
