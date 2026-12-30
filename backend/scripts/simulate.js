// SIMULATED TRAFFIC for demonstrations. Made-up vehicles crawl along a stretch of road, and everyone using
// this server sees it as labelled, simulated traffic. Do not run it where real drivers are routing.
//
//   node scripts/simulate.js                                    jam the road ahead of the latest real trip
//   node scripts/simulate.js --from 22.30,73.17 --to 22.32,73.19   jam that road instead
// Options: --minutes 10  --kph 5  --ahead 300 (metres)  --length 1500 (metres)  --url http://127.0.0.1:4000
import { parseArgs } from 'node:util';
import { closePostgres, pool } from '../src/config/database/postgres.js';
import * as navigation from '../src/repositories/postgres/navigation.js';
import { metres, nearestOnLine } from '../src/services/nav/geo.js';
import { hashKey, newKey } from '../src/services/nav/keys.js';
import { stretchOf } from '../src/services/nav/stretch.js';

const VEHICLES = 3;
const STEP_M = 40; // far enough apart to be matched to a road
const EVERY_MS = 3500; // the server needs positions at least 3 s apart
const MARGIN_M = 150; // speeds this close to a trip's ends are not counted

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    minutes: { type: 'string', default: '10' },
    kph: { type: 'string', default: '5' },
    ahead: { type: 'string', default: '300' },
    length: { type: 'string', default: '1500' },
    url: { type: 'string', default: 'http://127.0.0.1:4000' },
  },
});
const point = (text) => {
  const [latitude, longitude] = text.split(',').map(Number);
  return { latitude, longitude };
};

const key = newKey();
const client = await navigation.insertClient({
  name: 'Traffic simulator (SIMULATED)',
  keyHash: hashKey(key),
  simulated: true,
});

async function api(path, body) {
  const response = await fetch(`${values.url}/v1/nav${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(body ?? {}),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`${path}: ${payload.error?.message ?? response.status}`);
  return payload.data;
}

/** The road to slow down: ahead of the latest real driver, or along the route between --from and --to. */
async function target() {
  if (values.from && values.to) {
    const route = await api('/route', { origin: point(values.from), destination: point(values.to) });
    return route.geometry;
  }
  const trip = await navigation.findLatestRealTrip();
  if (!trip)
    throw new Error('No active trip in the last 10 minutes. Start one in the app, or pass --from and --to.');
  const line = trip.state.route.geometry;
  const at = trip.state.last ?? trip.origin;
  return [[at.latitude, at.longitude], ...line.slice(nearestOnLine(at, line).segment + 1)];
}

let trips = [];
let stopping = false;
const stop = () => (stopping = true);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
  const stretch = stretchOf(await target(), {
    ahead: Number(values.ahead) - MARGIN_M,
    length: Number(values.length) + 2 * MARGIN_M,
    step: STEP_M,
  });
  const [first, last] = [stretch[0], stretch.at(-1)];
  if (metres(first, last) < 2 * MARGIN_M)
    throw new Error('That road is too short to jam. Pick a longer trip.');
  for (let i = 0; i < VEHICLES; i += 1) {
    trips.push(await api('/trips', { origin: first, destination: last }));
  }
  console.log(
    `SIMULATED TRAFFIC: ${VEHICLES} made-up vehicles at ${values.kph} km/h for ${values.minutes} min.`,
  );
  console.log(
    `From ${first.latitude},${first.longitude} to ${last.latitude},${last.longitude}. Ctrl+C stops it.`,
  );
  const until = Date.now() + Number(values.minutes) * 60_000;
  for (let tick = 0; !stopping && Date.now() < until; tick += 1) {
    let segments = 0;
    for (const [i, trip] of trips.entries()) {
      // One step apart, so each road is soon seen by more than one vehicle.
      const position = stretch[Math.max(0, tick - i) % stretch.length];
      const update = await api(`/trips/${trip.tripId}/positions`, {
        ...position,
        speedKph: Number(values.kph),
      });
      segments = update.traffic.simulatedRoadSegments;
    }
    if (tick % 5 === 0) console.log(`SIMULATED: ${segments} road segments slowed.`);
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // Ending a simulated trip removes its speeds at once.
  for (const trip of trips)
    await api(`/trips/${trip.tripId}/end`).catch((error) => console.error(error.message));
  await pool.query('UPDATE nav_clients SET active = false WHERE id = $1', [client.id]);
  await closePostgres();
  console.log('Simulator stopped; its traffic is removed.');
}
