// The company routing API against a stand-in router, so routes and travel times are controlled.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { client, expectStatus, setup } from '../helpers/setup.js';

const A = { latitude: 22.3, longitude: 73.17 };
const Z = { latitude: 22.3, longitude: 73.19 };

function encode(points) {
  let out = '';
  const last = [0, 0];
  for (const point of points) {
    point.forEach((value, axis) => {
      const scaled = Math.round(value * 1e6);
      let delta = scaled - last[axis];
      last[axis] = scaled;
      delta = delta < 0 ? ~(delta << 1) : delta << 1;
      while (delta >= 32) {
        out += String.fromCharCode((32 | (delta & 31)) + 63);
        delta >>= 5;
      }
      out += String.fromCharCode(delta + 63);
    });
  }
  return out;
}

// `congested` makes the straight road slow; the router then prefers a detour to the north.
const world = { congested: false, requests: [] };
const tomtom = { requests: [], speedRequests: [], incidents: [] };
const fake = createServer((req, res) => {
  if (req.url.startsWith('/traffic/map/')) {
    tomtom.requests.push(req.url);
    return res.end('png bytes');
  }
  if (req.url.startsWith('/traffic/services/5/')) {
    return res.end(JSON.stringify({ incidents: tomtom.incidents }));
  }
  if (req.url.startsWith('/traffic/services/')) {
    tomtom.speedRequests.push(req.url);
    const coordinate = [{ latitude: 22.3, longitude: 73.175 }, { latitude: 22.3, longitude: 73.18 }];
    return res.end(JSON.stringify({ flowSegmentData: { currentSpeed: 12, freeFlowSpeed: 40, roadClosure: false, coordinates: { coordinate } } }));
  }
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    const body = JSON.parse(raw);
    if (body.shape) return res.end(JSON.stringify({
      shape: encode([[22.3, 73.175], [22.3, 73.18]]),
      edges: [{ id: 5, speed: 40, begin_shape_index: 0, end_shape_index: 1 }],
    }));
    world.requests.push(body);
    const from = body.locations[0];
    const to = body.locations.at(-1);
    const forced = body.locations.length > 2;
    const detour = !forced && (world.congested || body.exclude_locations);
    const points = detour
      ? [[from.lat, from.lon], [from.lat + 0.01, (from.lon + to.lon) / 2], [to.lat, to.lon]]
      : [[from.lat, from.lon], [to.lat, to.lon]];
    const time = detour ? 300 : world.congested ? 900 : 200;
    res.end(JSON.stringify({ trip: { summary: { length: 2, time }, legs: [{ shape: encode(points), maneuvers: [] }] } }));
  });
});

let context;
let call;
let as;
let other;

async function company(name, { simulated = false } = {}) {
  const { insertClient } = await import('../../src/repositories/postgres/navigation.js');
  const { hashKey, newKey } = await import('../../src/services/nav/keys.js');
  const key = newKey();
  await insertClient({ name, keyHash: hashKey(key), simulated });
  return (method, path, body) => call(method, `/v1/nav${path}`, { headers: { 'X-API-Key': key }, body });
}

const hospitalFile = join(tmpdir(), `mediroute-hospitals-${process.pid}.geojsonseq`);
const feature = (name, geometry) => JSON.stringify({ type: 'Feature', geometry, properties: { name } });
const ring = [[73.19, 22.3], [73.192, 22.3], [73.192, 22.302], [73.19, 22.302]];
const hospitals = [
  feature('Far Clinic', { type: 'Point', coordinates: [73.3, 22.4] }),
  feature('Near Hospital', { type: 'MultiPolygon', coordinates: [[ring]] }),
  feature('Near Hospital', { type: 'LineString', coordinates: ring }),
  feature(undefined, { type: 'Point', coordinates: [73.17, 22.3] }),
];

/** A one-tile traffic.tar holding one road edge, with the id the stand-in router matches to. */
function trafficFile() {
  const header = Buffer.alloc(512);
  header.write('0.gph', 0);
  header.write((40).toString(8).padStart(11, '0'), 124);
  const body = Buffer.alloc(512);
  body.writeBigUInt64LE(5n, 0);
  body.writeUInt32LE(1, 16);
  body.writeUInt32LE(3, 20);
  return Buffer.concat([header, body, Buffer.alloc(1024)]);
}
const trafficPath = join(tmpdir(), `mediroute-traffic-${process.pid}.tar`);

before(async () => {
  await writeFile(trafficPath, trafficFile());
  await writeFile(hospitalFile, hospitals.map((line) => `\x1e${line}\n`).join(''));
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  context = await setup({
    overrides: { TOMTOM_API_KEY: 'test-tomtom-key', TOMTOM_URL: `http://127.0.0.1:${fake.address().port}`, VALHALLA_URL: `http://127.0.0.1:${fake.address().port}`, HOSPITALS_PATH: hospitalFile, TRAFFIC_TAR_PATH: trafficPath },
  });
  call = client(context.app);
  as = await company('First');
  other = await company('Second');
  await context.pool.query('UPDATE road_reports SET expires_at = now()');
});
after(async () => {
  await context.teardown();
  fake.close();
  await rm(hospitalFile, { force: true });
  await rm(trafficPath, { force: true }).catch(() => {});
});

/** Makes the trip due for its periodic re-check. */
const age = (tripId) =>
  context.pool.query(`UPDATE nav_trips SET state = jsonb_set(state, '{checkedAt}', '0') WHERE id = $1`, [tripId]);
const start = async () =>
  expectStatus(await as('post', '/trips', { origin: A, destination: Z }), 201);
const move = async (tripId, position) =>
  expectStatus(await as('post', `/trips/${tripId}/positions`, position), 200);

describe('routing API', () => {
  it('serves TomTom traffic tiles without giving out the key', async () => {
    expectStatus(await call('get', '/v1/nav/traffic-tiles/12/2881/1786'), 401);
    const response = await as('get', '/traffic-tiles/12/2881/1786');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.equal(response.body.toString(), 'png bytes');
    assert.match(tomtom.requests.at(-1), /12\/2881\/1786\.png\?key=test-tomtom-key&tileSize=512$/);
    expectStatus(await as('get', '/traffic-tiles/2/9/0'), 400);
  });

  it('asks TomTom how fast the roads of a route are, once per place', async () => {
    const { getRedis } = await import('../../src/config/database/redis.js');
    const asked = await getRedis().keys('nav:asked:*');
    if (asked.length) await getRedis().del(...asked);
    tomtom.speedRequests.length = 0;
    const route = expectStatus(await as('post', '/route', { origin: A, destination: Z }), 200);
    assert.ok(route.traffic.tomtomRoadSegments >= 1);
    const first = tomtom.speedRequests.length;
    assert.ok(first >= 1);
    expectStatus(await as('post', '/route', { origin: A, destination: Z }), 200);
    assert.equal(tomtom.speedRequests.length, first);
  });

  it('marks jammed stretches and recalculates the route when asked', async () => {
    const trip = await start();
    assert.equal(trip.route.congestion[0].level, 'heavy');
    assert.equal(trip.route.congestion[0].path.length, 2);
    const here = { latitude: 22.3, longitude: 73.175 };
    const next = expectStatus(await as('post', `/trips/${trip.tripId}/reroute`, here), 200);
    assert.deepEqual(next.route.geometry[0], [here.latitude, here.longitude]);
    expectStatus(await other('post', `/trips/${trip.tripId}/reroute`, here), 404);
    expectStatus(await as('post', `/trips/${trip.tripId}/reroute`, {}), 400);
  });

  it('shows TomTom incidents and drives round closures but not jams', async () => {
    const incident = (id, iconCategory) => ({
      geometry: { type: 'Point', coordinates: [73.18, 22.3] },
      properties: { id, iconCategory, events: [{ description: id }], delay: 300 },
    });
    // An area is asked about once per half minute, so each case uses its own.
    const plan = async (longitude) =>
      expectStatus(await as('post', '/route', { origin: { latitude: 22.3, longitude }, destination: Z }), 200);
    await context.pool.query('UPDATE road_reports SET expires_at = now()');
    tomtom.incidents = [incident('queue', 6)];
    assert.equal((await plan(73.13)).geometry.length, 2);
    tomtom.incidents = [incident('closed', 8)];
    assert.equal((await plan(73.11)).geometry.length, 3); // round by the north
    const list = expectStatus(await as('get', '/incidents?south=22&north=22.5&west=73&east=73.5'), 200);
    assert.equal(list[0].type, 'road_closed');
    tomtom.incidents = [];
  });

  it('still avoids other blocks when one is reported where the ambulance stands', async () => {
    const block = (place) => as('post', '/reports', { ...place, type: 'road_blocked' });
    const here = expectStatus(await block(A), 201);
    const ahead = expectStatus(await block({ latitude: 22.3, longitude: 73.18 }), 201);
    const route = expectStatus(await as('post', '/route', { origin: A, destination: Z }), 200);
    assert.equal(route.blocksIgnored, false);
    assert.equal(route.geometry.length, 3); // round by the north
    for (const report of [here, ahead]) expectStatus(await as('delete', `/reports/${report.id}`), 200);
  });

  it('lets the website in without a key only when told to, and still refuses a wrong one', async () => {
    const { createApp } = await import('../../src/app.js');
    const open = client(createApp({ openDriverApp: true }));
    const path = '/v1/nav/reports?south=0&north=0&west=0&east=0';
    expectStatus(await open('get', path), 200);
    expectStatus(await open('get', path, { headers: { 'x-api-key': 'wrong' } }), 401);
    expectStatus(await call('get', path), 401);
  });

  it('refuses a missing or wrong key', async () => {
    expectStatus(await call('post', '/v1/nav/route', { body: {} }), 401);
    expectStatus(await call('post', '/v1/nav/route', { headers: { 'X-API-Key': 'mr_wrong' }, body: {} }), 401);
  });

  it('lists named hospitals nearest first and searches them', async () => {
    const list = expectStatus(await as('get', '/hospitals?latitude=22.3&longitude=73.17'), 200);
    assert.deepEqual(list.map((h) => h.name), ['Near Hospital', 'Far Clinic']);
    assert.equal(list[0].latitude, 22.301);
    const found = expectStatus(await as('get', '/hospitals?latitude=22.3&longitude=73.17&q=clinic'), 200);
    assert.deepEqual(found.map((h) => h.name), ['Far Clinic']);
    expectStatus(await as('get', '/hospitals?latitude=22.3'), 400);
  });

  it('routes an ambulance and validates input', async () => {
    const route = expectStatus(await as('post', '/route', { origin: A, destination: Z }), 200);
    assert.equal(route.durationSeconds, 200);
    assert.deepEqual(world.requests.at(-1).date_time, { type: 0 });
    expectStatus(await as('post', '/route', { origin: A, destination: Z, vehicle: { type: 'car' } }), 400); // ambulances only
    expectStatus(await as('post', '/route', { origin: A, destination: Z }), 200);
  });

  it('limits how fast one company can call', async () => {
    const { createApp } = await import('../../src/app.js');
    const limited = client(createApp({ rateLimits: { navAddress: { max: 1, windowSeconds: 60 } } }));
    const ip = '203.0.113.' + (process.pid % 200);
    expectStatus(await limited('get', '/v1/nav/reports', { ip }), 401);
    expectStatus(await limited('get', '/v1/nav/reports', { ip }), 429);
  });

  it('keeps trips private to the company that made them', async () => {
    const trip = await start();
    expectStatus(await other('get', `/trips/${trip.tripId}`), 404);
    expectStatus(await other('post', `/trips/${trip.tripId}/positions`, A), 404);
  });

  it('offers a faster route and applies it only when accepted', async () => {
    const trip = await start();
    world.congested = true;
    await age(trip.tripId);
    const update = await move(trip.tripId, A);
    assert.equal(update.offer.reason, 'faster');
    assert.equal(update.offer.savingSeconds, 600);
    assert.equal(update.route.geometry.length, 2);
    assert.equal(update.route.durationSeconds, 900); // the arrival time follows the traffic
    const accepted = expectStatus(
      await as('post', `/trips/${trip.tripId}/accept`, { offerId: update.offer.offerId }),
      200,
    );
    assert.equal(accepted.route.geometry.length, 3);
    assert.equal(accepted.offer, null);
    world.congested = false;
  });

  it('replaces the route after two fixes off it, not one', async () => {
    const trip = await start();
    const away = { latitude: 22.305, longitude: 73.175 };
    assert.equal((await move(trip.tripId, away)).changed, false);
    const second = await move(trip.tripId, away);
    assert.equal(second.changed, true);
    assert.equal(second.route.geometry[0][0], 22.305);
  });

  it('ignores a fix that is too vague', async () => {
    const trip = await start();
    assert.equal((await move(trip.tripId, { ...A, accuracy: 500 })).ignored, 'accuracy');
  });

  it('goes round a reported block, which only its company can withdraw', async () => {
    const trip = await start();
    const report = expectStatus(
      await other('post', '/reports', { latitude: 22.3, longitude: 73.18, type: 'road_blocked' }),
      201,
    );
    const update = await move(trip.tripId, A);
    assert.equal(update.offer.reason, 'blocked_ahead');
    assert.equal(world.requests.some((r) => r.exclude_locations?.[0].lon === 73.18), true);
    expectStatus(await as('delete', `/reports/${report.id}`), 404);
    expectStatus(await other('delete', `/reports/${report.id}`), 200);
  });

  it('labels simulated speeds and removes them when the simulated trip ends', async () => {
    const sim = await company('Simulator', { simulated: true });
    const trips = [];
    for (let i = 0; i < 2; i += 1) {
      const trip = expectStatus(await sim('post', '/trips', { origin: A, destination: Z }), 201);
      await context.pool.query(
        `UPDATE nav_trips SET state = jsonb_set(state, '{last}', $2) WHERE id = $1`,
        [trip.tripId, { latitude: 22.3, longitude: 73.175, at: Date.now() - 5000 }],
      );
      trips.push(trip);
    }
    let update;
    for (const trip of trips) {
      update = expectStatus(
        await sim('post', `/trips/${trip.tripId}/positions`, { latitude: 22.3, longitude: 73.18, speedKph: 5 }),
        200,
      );
    }
    assert.equal(update.traffic.simulatedRoadSegments, 1);
    const roads = expectStatus(await as('get', '/traffic?south=22&north=23&west=73&east=74'), 200);
    assert.deepEqual(roads, [{ path: [[22.3, 73.175], [22.3, 73.18]], kph: 5, level: 'heavy', simulated: true }]);
    assert.deepEqual(expectStatus(await as('get', '/traffic?south=10&north=11&west=73&east=74'), 200), []);
    for (const trip of trips) expectStatus(await sim('post', `/trips/${trip.tripId}/end`), 200);
    const after = await start();
    assert.equal(after.traffic.simulatedRoadSegments, 0);
  });

  it('closes a trip to further positions', async () => {
    const trip = await start();
    expectStatus(await as('post', `/trips/${trip.tripId}/end`), 200);
    expectStatus(await as('post', `/trips/${trip.tripId}/positions`, A), 409);
  });
});
