export function parsePrice(str) {
  const normalized = str.replace(/\s/g, '').replace(',', '.').replace(/[^\d.]/g, '');
  return parseFloat(normalized) || 0;
}

export function parseDaysLeft(str) {
  const match = str.match(/(\d+)\s*p/);
  return match ? parseInt(match[1], 10) : 0;
}

export function parseDurationMs(str) {
  const days = parseInt(str.match(/(\d+)\s*p/)?.[1] || '0', 10);
  const hours = parseInt(str.match(/(\d+)\s*h/)?.[1] || '0', 10);
  const minutes = parseInt(str.match(/(\d+)\s*m/)?.[1] || '0', 10);
  return ((days * 24 + hours) * 60 + minutes) * 60 * 1000;
}

// Kinnistusregistri registriosa number — unique per property (each apartment has
// its own) and unchanged when the same property is re-listed under a new okid.
// The property being sold is named first; later mentions are servitudes etc.
function parseRegistryNumber(text) {
  return text?.match(/registrios\w*\s+(?:nr\.?|numbriga|numbril|number)\s*:?\s*(\d{5,})/i)?.[1] || null;
}

function normalizeAddress(s) {
  return (s || '').toLowerCase().replace(/\b(tn|tänav|mnt|maantee)\b/g, '').replace(/[^a-zõäöüšž0-9]/g, '');
}

// Identifies the same property across re-listings. Falls back to the address
// when the announcement has no registry number — but only if the address pins
// down a single unit: apartment listings often give just the building's address.
// (catastral_unit is no use here: all apartments in a building share it.)
export function parsePropertyKey({ body, address, city }) {
  const registryNumber = parseRegistryNumber(body);
  if (registryNumber) return `reg:${registryNumber}`;

  if (!address) return null;
  const isApartment = /korter|eluruum|eriomand/i.test((body || '').slice(0, 1000));
  const hasApartmentNumber = /\d+\s*[a-z]?\s*[-–/]\s*\d+/i.test(address);
  if (isApartment && !hasApartmentNumber) return null;
  return `addr:${normalizeAddress(address)}|${normalizeAddress(city)}`;
}

export function formatDate(value) {
  return new Date(value).toLocaleDateString('et-EE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function formatPercent(n) {
  return new Intl.NumberFormat('et-EE', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(n) + '%';
}

export function formatPrice(n) {
  const hasCents = Math.round(n * 100) % 100 !== 0;
  return new Intl.NumberFormat('et-EE', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(n);
}
