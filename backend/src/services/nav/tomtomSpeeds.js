// Real road speeds from TomTom for the roads a route uses, written where the router reads live traffic.
// Only the roads asked about get one, so a route is checked before it is offered.
import { env } from '../../config/env.js';
import { rateLimit } from '../../repositories/redis/index.js';
import * as store from '../../repositories/redis/traffic.js';
import { logger } from '../../utils/logger.js';
import { metres, nearestOnLine } from './geo.js';
import { stretchOf } from './stretch.js';
import * as traffic from './trafficService.js';
import * as router from './valhallaClient.js';

const SPACING_M = 600;
const AHEAD_M = 12_000; // further on, the traffic will have changed before the ambulance gets there
const PARALLEL = 5;
const TIMEOUT_MS = 3000;
const ASK_AGAIN_SECONDS = 3 * 60;
const COVERED_M = 30;
const MONTH_SECONDS = 32 * 24 * 60 * 60;

async function withinAllowance() {
  const month = new Date().toISOString().slice(0, 7);
  const { count } = await rateLimit.hitRateLimit('tomtom-segments', month, MONTH_SECONDS);
  return count <= env.TOMTOM_MONTHLY_SEGMENT_LIMIT;
}

/** The road TomTom sees nearest a point: its speed now and where it runs, or null. */
async function segmentAt({ latitude, longitude }) {
  const url = new URL(`${env.TOMTOM_URL}/traffic/services/4/flowSegmentData/absolute/14/json`);
  url.search = new URLSearchParams({
    key: env.TOMTOM_API_KEY,
    point: `${latitude},${longitude}`,
    unit: 'KMPH',
  });
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      logger.warn('TomTom speed request failed', { status: response.status });
      return null;
    }
    const data = (await response.json()).flowSegmentData;
    return {
      kph: data.roadClosure ? 1 : data.currentSpeed,
      level: data.roadClosure ? 'heavy' : traffic.levelOf(data.currentSpeed, data.freeFlowSpeed),
      path: data.coordinates.coordinate.map((c) => [c.latitude, c.longitude]),
    };
  } catch {
    logger.warn('TomTom speed request failed', { status: 'no answer' });
    return null; // the error itself is not logged: the message could carry the address, and the address carries the key
  }
}

async function learn(point, roads) {
  if (roads.some((road) => nearestOnLine(point, road).distance < COVERED_M)) return;
  const place = `${point.latitude.toFixed(3)},${point.longitude.toFixed(3)}`;
  if (!(await store.claimPlace(place, ASK_AGAIN_SECONDS)) || !(await withinAllowance())) return;
  const segment = await segmentAt(point);
  if (!segment) return;
  roads.push(segment.path);
  const edges = await router.matchShape(segment.path);
  await traffic.recordTomTom(edges, segment);
}

/** Brings the speeds along the next stretch of a route up to date. Failures never affect the driver. */
export async function refresh(line) {
  if (!env.TOMTOM_API_KEY || !env.TRAFFIC_TAR_PATH || line.length < 2) return;
  try {
    const points = stretchOf(line, { ahead: 0, length: AHEAD_M, step: SPACING_M });
    const end = { latitude: line.at(-1)[0], longitude: line.at(-1)[1] };
    if (metres(points.at(-1), end) < SPACING_M) points.push(end);
    const roads = [];
    for (let i = 0; i < points.length; i += PARALLEL) {
      await Promise.all(points.slice(i, i + PARALLEL).map((point) => learn(point, roads)));
    }
  } catch (error) {
    logger.warn('TomTom speeds not updated', { error: error.message });
  }
}
