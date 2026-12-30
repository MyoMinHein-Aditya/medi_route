// Live traffic pictures from TomTom (https://docs.tomtom.com/traffic-api), shown on the driver map.
// Display only: routes and arrival times do not use it. The key stays on the server.
import { env } from '../../config/env.js';
import { rateLimit } from '../../repositories/redis/index.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

const TIMEOUT_MS = 5000;
const MONTH_SECONDS = 32 * 24 * 60 * 60;

const unavailable = (message) => new AppError('TRAFFIC_UNAVAILABLE', message);

/** One 512 px tile of traffic flow, as a PNG. */
export async function trafficTile({ z, x, y }) {
  if (!env.TOMTOM_API_KEY) throw unavailable('TomTom traffic is not set up.');
  // Stop before TomTom's free monthly allowance is used up.
  const { count } = await rateLimit.hitRateLimit(
    'tomtom-tiles',
    new Date().toISOString().slice(0, 7),
    MONTH_SECONDS,
  );
  if (count > env.TOMTOM_MONTHLY_TILE_LIMIT)
    throw unavailable("This month's TomTom traffic allowance is used up.");

  const url = new URL(`${env.TOMTOM_URL}/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png`);
  url.search = new URLSearchParams({ key: env.TOMTOM_API_KEY, tileSize: '512' });
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.ok) return Buffer.from(await response.arrayBuffer());
  } catch {
    // Not logged: the message could carry the address, and the address carries the key.
  }
  logger.warn('TomTom traffic request failed', { status: response?.status ?? 'no answer' });
  throw unavailable('TomTom traffic cannot be reached.');
}
