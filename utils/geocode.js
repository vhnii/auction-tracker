// Cadastral unit -> coordinates, from Maa-amet's public cadastre WFS (no API key).
const WFS_URL = 'https://gsavalik.envir.ee/geoserver/kataster/ows';
const BATCH_SIZE = 50;
const TIMEOUT_MS = 15 * 1000;

// middle of the parcel's bounding box — precise enough for a map marker
function getCenter(geometry) {
  const points = geometry.coordinates.flat(geometry.type === 'MultiPolygon' ? 2 : 1);
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return {
    lat: (Math.min(...lats) + Math.max(...lats)) / 2,
    lon: (Math.min(...lons) + Math.max(...lons)) / 2,
  };
}

// Units the cadastre doesn't know are simply absent from the result.
export async function geocodeCadastralUnits(units) {
  // the units are scraped text that ends up inside a query, so only let valid ones through
  const valid = units.filter((unit) => /^\d{5}:\d{3}:\d{4}$/.test(unit));
  const locations = [];

  for (let i = 0; i < valid.length; i += BATCH_SIZE) {
    const batch = valid.slice(i, i + BATCH_SIZE);
    const response = await fetch(WFS_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: new URLSearchParams({
        service: 'WFS',
        version: '2.0.0',
        request: 'GetFeature',
        typeNames: 'kataster:ky_kehtiv',
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        CQL_FILTER: `tunnus IN (${batch.map((unit) => `'${unit}'`).join(',')})`,
      }),
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch cadastral unit locations: ${response.status}`);
    }

    const { features } = await response.json();
    for (const { properties, geometry } of features) {
      locations.push({ unit: properties.tunnus, ...getCenter(geometry) });
    }
  }

  return locations;
}
