import { env } from '../../config/env.js';
import * as samples from '../../repositories/redis/traffic.js';
import { logger } from '../../utils/logger.js';
import { openTrafficTar } from './trafficTar.js';

const live = new Map(); // edges carrying a live speed -> {kph, simulated, tomtom, level (TomTom's)}
let tar;

function file() {
  if (tar !== undefined) return tar;
  tar = null;
  if (env.TRAFFIC_TAR_PATH) {
    try {
      tar = openTrafficTar(env.TRAFFIC_TAR_PATH);
    } catch (error) {
      logger.warn('live traffic disabled', { error: error.message });
    }
  }
  return tar;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The speed an edge gets: the middle of what enough different trips saw, otherwise none. */
export const edgeSpeed = (values, minVehicles = env.TRAFFIC_MIN_VEHICLES) =>
  values.length >= minVehicles ? median(values) : null;

/** Picks the speed our own vehicles give an edge: real trips first, simulated ones never mixed in. */
export function selectEdgeSpeed(values, minVehicles = env.TRAFFIC_MIN_VEHICLES) {
  for (const simulated of [false, true]) {
    const speeds = values.filter((value) => Boolean(value.simulated) === simulated).map((value) => value.kph);
    const kph = edgeSpeed(speeds, minVehicles);
    if (kph !== null) return { kph, simulated };
  }
  return null;
}

/** Our own ambulances win where enough of them were seen; otherwise TomTom's speed, if it was asked. */
async function apply(edgeId) {
  const values = await samples.getSamples(edgeId);
  const own = selectEdgeSpeed(values);
  let kph = own?.kph ?? null;
  const tomtom = kph === null;
  let level;
  if (tomtom) ({ kph, level } = (await samples.getTomTom(edgeId)) ?? { kph: null });
  if (kph !== null) {
    const simulated = own?.simulated ?? false;
    if (file()?.write(edgeId, kph)) live.set(String(edgeId), { kph, simulated, tomtom, level });
  } else if (live.delete(String(edgeId))) {
    file()?.write(edgeId, null);
  }
  if (!values.length && kph === null) await samples.forgetEdge(edgeId);
}

export async function recordSpeed(segments, tripId, { kph, simulated }) {
  for (const segment of segments) if (segment.path) await samples.saveShape(segment);
  const edgeIds = segments.map((segment) => segment.id);
  await samples.addSample(edgeIds, tripId, { kph: Math.round(kph), simulated });
  for (const edgeId of edgeIds) await apply(edgeId);
}

export async function recordTomTom(segments, { kph, level }) {
  const edgeIds = segments.map((segment) => segment.id);
  await samples.setTomTom(edgeIds, { kph: Math.round(kph), level });
  for (const edgeId of edgeIds) await apply(edgeId);
}

/** Takes one trip's speeds off the roads at once. */
export async function forgetTrip(tripId) {
  for (const edgeId of await samples.sampledEdges()) {
    if (await samples.removeSample(edgeId, tripId)) await apply(edgeId);
  }
}

/** Drops speeds that have gone stale. */
export async function sweep() {
  for (const edgeId of new Set([...(await samples.sampledEdges()), ...live.keys()])) await apply(edgeId);
}

/** At start-up the file may hold speeds from before a restart: clear it, then re-apply what is fresh. */
export async function reset() {
  file()?.clearAll();
  live.clear();
  await sweep();
}

export function status() {
  const roads = [...live.values()];
  return {
    enabled: Boolean(file()),
    liveRoadSegments: roads.filter((road) => !road.tomtom).length,
    simulatedRoadSegments: roads.filter((road) => road.simulated).length,
    tomtomRoadSegments: roads.filter((road) => road.tomtom).length,
  };
}

/** How slow a road is compared with its normal speed. */
export function levelOf(kph, normalKph) {
  const share = kph / normalKph;
  return share < 0.4 ? 'heavy' : share < 0.7 ? 'slow' : 'free';
}

/** Roads with a live speed inside the area, for drawing on a map. */
export async function roads({ south, north, west, east }, limit = 1000) {
  const found = [];
  for (const [edgeId, { kph, simulated, tomtom }] of live) {
    if (found.length >= limit) break;
    if (tomtom) continue; // TomTom's traffic is drawn from its own tiles
    const shape = await samples.getShape(edgeId);
    if (!shape?.path.some(([lat, lng]) => lat >= south && lat <= north && lng >= west && lng <= east))
      continue;
    found.push({ path: shape.path, kph, level: levelOf(kph, shape.normalKph), simulated });
  }
  return found;
}

/** The slow and jammed stretches among a route's road edges, for colouring the route. */
export async function congestion(edges) {
  const found = [];
  for (const edge of edges) {
    const road = live.get(String(edge.id));
    if (!road || edge.path.length < 2) continue;
    const level = road.tomtom ? road.level : levelOf(road.kph, edge.normalKph);
    if (level === 'slow' || level === 'heavy') found.push({ level, path: edge.path });
  }
  return found;
}
