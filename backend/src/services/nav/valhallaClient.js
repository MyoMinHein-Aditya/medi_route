import { env } from '../../config/env.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { decodePolyline } from './geo.js';

const TIMEOUT_MS = 8000;
// Valhalla's codes for "no road near a point" and "no path between them".
const NO_ROUTE_CODES = new Set([170, 171, 442]);
// Valhalla maneuver types that a driver sees as something other than "carry on".
const TURNS = {
  4: 'arrive',
  5: 'arrive',
  6: 'arrive',
  9: 'slight_right',
  10: 'right',
  11: 'right',
  14: 'left',
  15: 'left',
  16: 'slight_left',
  12: 'uturn',
  13: 'uturn',
  18: 'slight_right',
  19: 'slight_left',
  20: 'slight_right',
  21: 'slight_left',
  23: 'slight_right',
  24: 'slight_left',
  26: 'roundabout',
  27: 'roundabout',
};
const at = ({ latitude, longitude }) => ({ lat: latitude, lon: longitude });

async function call(action, body) {
  let response;
  try {
    response = await fetch(`${env.VALHALLA_URL.replace(/\/$/, '')}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    logger.warn('routing server unreachable', { error: error.message });
    throw new AppError('ROUTING_UNAVAILABLE', 'The routing server is not available.');
  }
  const payload = await response.json().catch(() => null);
  if (response.ok && payload) return payload;
  if (NO_ROUTE_CODES.has(payload?.error_code)) {
    throw new AppError('NO_ROUTE', 'No road route was found between these points for an ambulance.');
  }
  logger.warn('routing server error', { status: response.status, code: payload?.error_code });
  throw new AppError('ROUTING_UNAVAILABLE', 'The routing server could not answer.');
}

/**
 * Best route through `points` under current live speeds. `via` points are passed through, which is how
 * the time of a route already being driven is measured. `avoid` lists blocked places.
 */
export async function route(points, costing, { via = [], avoid = [] } = {}) {
  const [from, to] = points;
  const payload = await call('route', {
    locations: [at(from), ...via.map((p) => ({ ...at(p), type: 'through' })), at(to)],
    ...costing,
    date_time: { type: 0 }, // "now": the setting that makes live speeds apply
    ...(avoid.length && { exclude_locations: avoid.slice(0, 50).map(at) }),
  });
  const { legs, summary } = payload.trip;
  const geometry = [];
  const steps = [];
  let offset = 0;
  for (const leg of legs) {
    const shape = decodePolyline(leg.shape);
    for (const maneuver of leg.maneuvers) {
      steps.push({
        turn: TURNS[maneuver.type] ?? 'straight',
        instruction: maneuver.instruction,
        street: maneuver.street_names?.[0] ?? null,
        atKm: Math.round(offset * 1000) / 1000,
      });
      offset += maneuver.length;
    }
    geometry.push(...shape);
  }
  return {
    distanceKm: Math.round(summary.length * 1000) / 1000,
    durationSeconds: Math.round(summary.time),
    geometry,
    steps,
  };
}

export async function reachable() {
  try {
    return (
      await fetch(`${env.VALHALLA_URL.replace(/\/$/, '')}/status`, { signal: AbortSignal.timeout(2000) })
    ).ok;
  } catch {
    return false;
  }
}

/** The road edges along a line of `[lat, lng]` points (id, shape, normal speed), or `[]` if unmatched. */
export async function matchShape(line) {
  try {
    const { edges, shape } = await call('trace_attributes', {
      shape: line.map(([lat, lon]) => ({ lat, lon })),
      costing: 'auto',
      shape_match: 'map_snap',
    });
    const points = shape ? decodePolyline(shape) : [];
    return edges.map((edge) => ({
      id: edge.id,
      normalKph: edge.speed,
      path: points.slice(edge.begin_shape_index, edge.end_shape_index + 1),
    }));
  } catch {
    return [];
  }
}

export const matchEdges = (from, to) => matchShape([from, to].map((p) => [p.latitude, p.longitude]));
