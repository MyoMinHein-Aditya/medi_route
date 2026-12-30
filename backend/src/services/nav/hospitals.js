// Hospitals from OpenStreetMap, exported by scripts/prepare-routing.ps1 (one GeoJSON feature per line).
import { readFile } from 'node:fs/promises';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { metres } from './geo.js';

const SAME_PLACE_DEGREES = 3; // decimals: about 100 m

/** A point as it is; an outline becomes the average of its outer ring. Lines repeat an outline: skipped. */
function centre({ type, coordinates }) {
  if (type === 'Point') return coordinates;
  const ring = type === 'Polygon' ? coordinates[0] : type === 'MultiPolygon' ? coordinates[0][0] : null;
  if (!ring) return null;
  return [0, 1].map((axis) => ring.reduce((sum, p) => sum + p[axis], 0) / ring.length);
}

export function parseHospitals(text) {
  const found = new Map();
  for (const line of text.split('\n')) {
    const json = line.replace(/\x1e/g, '').trim(); // eslint-disable-line no-control-regex
    if (!json) continue;
    const { geometry, properties: p } = JSON.parse(json);
    const name = p['name:en'] ?? p.name;
    const at = name && centre(geometry);
    if (!at) continue;
    const [longitude, latitude] = at.map((value) => Math.round(value * 1e6) / 1e6);
    const id = `${name}@${latitude.toFixed(SAME_PLACE_DEGREES)},${longitude.toFixed(SAME_PLACE_DEGREES)}`;
    const address = p['addr:full'] ?? ([p['addr:street'], p['addr:city']].filter(Boolean).join(', ') || null);
    const search = [name, p.name, address].filter(Boolean).join(' ').toLowerCase();
    found.set(id, { name, address, latitude, longitude, search });
  }
  return [...found.values()];
}

let loading;
function load() {
  loading ??= readFile(env.HOSPITALS_PATH, 'utf8')
    .then(parseHospitals)
    .catch((error) => {
      loading = undefined; // the file may be installed later
      logger.warn('hospital list not loaded', { error: error.message });
      throw new AppError('HOSPITALS_UNAVAILABLE', 'The hospital list is not installed.');
    });
  return loading;
}

/** Nearest first; `q` matches the name or address. */
export async function findHospitals({ latitude, longitude, q, limit }) {
  const wanted = q?.toLowerCase();
  return (await load())
    .filter((h) => !wanted || h.search.includes(wanted))
    .map((h) => ({ hospital: h, away: metres({ latitude, longitude }, h) }))
    .sort((a, b) => a.away - b.away)
    .slice(0, limit)
    .map(({ hospital: { search: _search, ...h }, away }) => ({
      ...h,
      distanceKm: Math.round(away / 100) / 10,
    }));
}
