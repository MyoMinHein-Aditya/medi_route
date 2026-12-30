import { env } from '../../config/env.js';
import { rateLimit } from '../../repositories/redis/index.js';
import { logger } from '../../utils/logger.js';

const TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 30_000;
// Only what a vehicle cannot drive through. Jams and lane closures already show in the road speeds, and
// avoiding those roads outright could send an ambulance the long way round.
const BLOCKING_TYPES = new Set(['road_closed', 'accident', 'flooded']);
const MONTH_SECONDS = 32 * 24 * 60 * 60;
const CATEGORIES = {
  1: 'accident',
  6: 'jam',
  7: 'lane_closed',
  8: 'road_closed',
  9: 'roadworks',
  11: 'flooded',
};

const cache = new Map();

export const isBlockingIncident = (incident) => BLOCKING_TYPES.has(incident.type);

function pointOf(geometry) {
  if (!geometry?.coordinates) return null;
  const coord =
    geometry.type === 'Point'
      ? geometry.coordinates
      : geometry.coordinates[Math.floor(geometry.coordinates.length / 2)];
  if (!Array.isArray(coord) || coord.length < 2) return null;
  return { latitude: coord[1], longitude: coord[0] };
}

export async function incidents({ south, north, west, east }) {
  if (!env.TOMTOM_API_KEY) return [];
  const key = [south, north, west, east].map((n) => n.toFixed(2)).join(',');
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.list;

  const month = new Date().toISOString().slice(0, 7);
  const { count } = await rateLimit.hitRateLimit('tomtom-incidents', month, MONTH_SECONDS);
  if (count > env.TOMTOM_MONTHLY_INCIDENT_LIMIT) return [];

  const params = new URLSearchParams({
    bbox: `${west},${south},${east},${north}`,
    fields:
      '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description},from,to,delay}}}',
    language: 'en-GB',
    timeValidityFilter: 'present',
    key: env.TOMTOM_API_KEY,
  });
  const url = `${env.TOMTOM_URL}/traffic/services/5/incidentDetails?${params}`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return [];
    const payload = await response.json();
    const list = [];
    for (const item of payload?.incidents ?? []) {
      const point = pointOf(item.geometry);
      if (!point) continue;
      const props = item.properties ?? {};
      list.push({
        id: props.id ?? `${point.latitude},${point.longitude}`,
        ...point,
        type: CATEGORIES[props.iconCategory] ?? 'incident',
        description: props.events?.[0]?.description ?? 'Traffic incident',
        delaySeconds: props.delay ?? 0,
        from: props.from ?? null,
        to: props.to ?? null,
      });
    }
    cache.set(key, { at: Date.now(), list });
    return list;
  } catch (error) {
    // Not the message: it could carry the address, and the address carries the key.
    logger.warn('tomtom incidents failed', { error: error.name });
    return [];
  }
}

export async function blockingIncidents(area) {
  return (await incidents(area)).filter(isBlockingIncident);
}
