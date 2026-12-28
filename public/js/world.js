// Natural Earth includes regions that cross the date line. Split them at
// 180° so planar renderers don't draw their edges across the entire map.
function splitRing(ring) {
  if (!ring.some(([lon], i) => i && Math.abs(lon - ring[i - 1][0]) > 180)) return [ring];
  const east = [], west = [];
  for (let i = 0; i < ring.length; i++) {
    const [lon, lat] = ring[i];
    if (i && Math.abs(lon - ring[i - 1][0]) > 180) {
      const [prevLon, prevLat] = ring[i - 1];
      const distance = 360 - Math.abs(prevLon - lon);
      const at = distance ? prevLat + (lat - prevLat) * (180 - Math.abs(prevLon)) / distance : lat;
      east.push([180, at]);
      west.push([-180, at]);
    }
    (lon > 0 ? east : west).push([lon, lat]);
  }
  return [east, west].filter(part => part.length >= 3);
}

async function worldPolygons() {
  const response = await fetch('/assets/world.json');
  const data = await response.json();
  const polygons = [];
  for (const feature of topojson.feature(data, data.objects.countries).features) {
    // The south pole extends past the Web Mercator latitude limit.
    if (feature.properties.name === 'Antarctica') continue;
    const { type, coordinates } = feature.geometry;
    for (const [outer, ...holes] of type === 'Polygon' ? [coordinates] : coordinates) {
      for (const ring of splitRing(outer)) {
        const side = ring[0][0] > 0;
        polygons.push([ring, ...holes.filter(hole => ring === outer || (hole[0][0] > 0) === side)]);
      }
    }
  }
  return polygons;
}
