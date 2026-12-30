// Routing API against the running stack: `node tests/e2e/nav.mjs http://localhost:8080 <api-key>`.
// Takes about two minutes: two vehicles crawl along a route and a third is offered a faster one.

const [base = 'http://localhost:8080', key] = process.argv.slice(2);
if (!key) throw new Error('usage: node tests/e2e/nav.mjs <base-url> <api-key>');
const positions = (route) => route.geometry.map(([latitude, longitude]) => ({ latitude, longitude }));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
  if (!ok) failed += 1;
};

async function api(method, path, body) {
  const response = await fetch(`${base}/v1/nav${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: body && JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${JSON.stringify(payload.error)}`);
  return payload.data;
}

const origin = { latitude: 22.3, longitude: 73.17 };
const destination = { latitude: 22.32, longitude: 73.19 };
const trip = () => api('POST', '/trips', { origin, destination });
const km = (route) => `${route.distanceKm} km ${route.durationSeconds} s`;


const hospitals = await api('GET', `/hospitals?latitude=${origin.latitude}&longitude=${origin.longitude}&limit=5`);
check('nearby hospitals', hospitals.length === 5, hospitals[0]?.name);

const driver = await trip();
const others = [await trip(), await trip()];
const points = positions(driver.route);
const middle = points.slice(Math.floor(points.length * 0.25), Math.floor(points.length * 0.75));
console.log(`two vehicles crawling along ${middle.length} points of the route...`);
let seen = 0;
for (let i = 0; i < middle.length; i += 3) {
  for (const other of others) {
    const update = await api('POST', `/trips/${other.tripId}/positions`, { ...middle[i], speedKph: 4 });
    seen = update.traffic.liveRoadSegments;
  }
  await sleep(3200);
}
check('live speeds from two vehicles', seen > 0, `${seen} road segments`);

const update = await api('POST', `/trips/${driver.tripId}/positions`, origin);
check(
  'faster route offered',
  update.offer?.reason === 'faster',
  update.offer ? `saves ${update.offer.savingSeconds} s: ${km(update.offer.route)}` : 'no offer',
);
if (update.offer) {
  const accepted = await api('POST', `/trips/${driver.tripId}/accept`, { offerId: update.offer.offerId });
  check('offer accepted', accepted.route.distanceKm === update.offer.route.distanceKm);
}

const blocked = await trip();
const line = positions(blocked.route);
const report = await api('POST', '/reports', { ...line[Math.floor(line.length / 2)], type: 'road_blocked' });
const after = await api('POST', `/trips/${blocked.tripId}/positions`, origin);
check('way round a block', after.offer?.reason === 'blocked_ahead', after.offer ? km(after.offer.route) : 'no offer');

await api('DELETE', `/reports/${report.id}`);
for (const t of [driver, blocked, ...others]) await api('POST', `/trips/${t.tripId}/end`);
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exitCode = failed ? 1 : 0;
