import './driver.css';
import { createApi } from './api.js';
import { h } from './dom.js';
import { distanceKm } from './geo.js';
import {
  isStale,
  shouldSend,
  simulatePosition,
  unavailableReason,
  usable,
  watchPosition
} from './gps.js';
import { drawIcons, setIcon } from './icons.js';
import { createNavMap } from './navMap.js';
import { formatMeters, measure, nextManeuver, pointAt, snap } from './navigation.js';

const ARRIVED_KM = 0.08;
const KEEP_CURRENT_MS = 2 * 60_000; // after "Keep current", no further faster-route offers for a while
const REPORTS_EVERY_MS = 30_000;
const TRAFFIC_EVERY_MS = 10_000;
const TOMTOM_EVERY_MS = 2 * 60_000; // each refresh uses up part of the free allowance
const SHOWABLE_ACCURACY_M = 1000; // vaguer than this, a fix says nothing about where the vehicle is
const HEADING_MPS = 1.5; // slower than this, the phone's own heading is noise
const LIST_MOVED_KM = 0.5;
const FORMER_ROUTE_MS = 20_000; // how long the replaced route stays on the map
const HOME = { latitude: 22.3072, longitude: 73.1812 };

const byId = (id) => document.getElementById(id);
const text = (id, value) => {
  byId(id).textContent = value;
};
const show = (id, visible) => byId(id).classList.toggle('hidden', !visible);

const saved = (name) => {
  try {
    return JSON.parse(localStorage.getItem(`mediroute.${name}`));
  } catch {
    return null;
  }
};
const save = (name, value) => {
  if (value === null) localStorage.removeItem(`mediroute.${name}`);
  else localStorage.setItem(`mediroute.${name}`, JSON.stringify(value));
};

const state = {
  hospital: null, // the destination of the trip, or the one waiting for a first GPS fix
  trip: null,
  changing: false, // picking another hospital during a trip
  former: null, // {geometry, until}: the route before the last change
  path: null,
  progress: 0,
  next: 1,
  offRoute: false,
  watching: false,
  gpsError: '', // why there is no position, kept on screen until there is one
  fix: null,
  sent: null,
  online: true,
  keepUntil: 0,
  reports: [],
  reportsAt: 0,
  incidents: [],
  roads: [],
  roadsAt: 0,
  tomtomAt: Date.now(),
  tomtom: false, // whether TomTom's traffic is on the map
  heading: 0,
  listedFrom: null
};
const api = createApi();
const map = createNavMap(byId('nav-map'), {
  onTomTom: (on) => {
    if (state.tomtom === on) return;
    state.tomtom = on;
    render();
  }
});

/** Trip calls run one at a time, so a late answer cannot undo a newer one. */
let queue = Promise.resolve();
const serial = (work) => (queue = queue.then(work, work));

let toastTimer;
function toast(message, undo) {
  text('toast-text', message);
  show('toast', true);
  show('toast-undo', Boolean(undo));
  byId('toast-undo').onclick = () => {
    show('toast', false);
    undo();
  };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show('toast', false), 8000);
}

/** Every failure ends here: connection state and a message for the driver. */
function fail(error) {
  state.online = error.status !== 0;
  toast(error.message);
  render();
}

// --- Trip -------------------------------------------------------------------

function applyTrip(trip) {
  const route = trip.route;
  const previous = state.trip?.route;
  const changed =
    !previous ||
    previous.distanceKm !== route.distanceKm ||
    previous.geometry.length !== route.geometry.length ||
    String(previous.geometry[0]) !== String(route.geometry[0]);
  state.trip = trip;
  if (changed) {
    if (previous)
      state.former = { geometry: previous.geometry, until: Date.now() + FORMER_ROUTE_MS };
    state.path = measure(route.geometry);
    Object.assign(state, { progress: 0, next: 1, offRoute: false });
    followRoute();
  }
}

function clearTrip() {
  Object.assign(state, {
    trip: null,
    path: null,
    hospital: null,
    offRoute: false,
    former: null,
    changing: false
  });
  save('trip', null);
  render();
  loadHospitals();
}

/** Places the latest usable fix on the route. */
function followRoute() {
  const { path, fix } = state;
  if (!path || !usable(fix)) return;
  const { offKm, progress, next } = snap(path, fix);
  state.offRoute = offKm > Math.max(0.05, fix.accuracy / 1000);
  // Off the route, progress along it means nothing: keep the last value until the new route.
  if (!state.offRoute) Object.assign(state, { progress, next });
}

function startTrip() {
  const { hospital, fix } = state;
  return serial(async () => {
    if (state.trip || state.hospital !== hospital) return;
    text('finder-note', `Finding the way to ${hospital.name}…`);
    try {
      const trip = await api('POST', '/trips', {
        origin: { latitude: fix.latitude, longitude: fix.longitude },
        destination: { latitude: hospital.latitude, longitude: hospital.longitude }
      });
      state.online = true;
      state.sent = null;
      save('trip', { tripId: trip.tripId, hospital });
      applyTrip(trip);
    } catch (error) {
      state.hospital = null;
      fail(error);
    }
    text('finder-note', '');
    render();
  });
}

/** Ends the present trip so that a new one can be started to another hospital. */
async function choose(hospital) {
  if (state.trip) {
    if (!state.changing) return;
    const { tripId } = state.trip;
    try {
      await serial(() => api('POST', `/trips/${tripId}/end`));
    } catch (error) {
      if (error.status !== 404) return fail(error);
    }
    clearTrip();
  }
  state.hospital = hospital;
  openList(false);
  if (usable(state.fix) && !isStale(state.fix)) return startTrip();
  text('finder-note', `Waiting for GPS, then routing to ${hospital.name}.`);
  if (!state.watching) toggleGps();
  render();
}

function sendPosition() {
  const { trip, fix } = state;
  if (!trip || !shouldSend(fix, state.sent)) return;
  state.sent = { at: fix.at, sentAt: Date.now() };
  const { latitude, longitude, accuracy, speed } = fix;
  serial(async () => {
    if (state.trip?.tripId !== trip.tripId) return;
    try {
      const update = await api('POST', `/trips/${trip.tripId}/positions`, {
        latitude,
        longitude,
        accuracy,
        ...(speed !== null && speed >= 0 && { speedKph: Math.min(300, speed * 3.6) }),
        ...(fix.simulated && { simulated: true })
      });
      state.online = true;
      applyTrip(update);
      if (update.changed) toast('You left the route. Here is the new one.');
      else if (update.routingUnavailable)
        toast('Cannot re-check the route right now. Keeping this one.');
      render();
    } catch (error) {
      // Gone or ended elsewhere: there is nothing left to follow.
      if (error.status === 404 || error.status === 409) clearTrip();
      fail(error);
    }
  });
}

function acceptOffer() {
  const { trip } = state;
  serial(async () => {
    if (!trip?.offer) return;
    try {
      applyTrip(await api('POST', `/trips/${trip.tripId}/accept`, { offerId: trip.offer.offerId }));
    } catch (error) {
      fail(error);
    }
    render();
  });
}

/** Recalculates from the present position, on the driver's request. */
function reroute() {
  const { trip, fix } = state;
  if (!trip || !usable(fix) || isStale(fix))
    return toast('Start GPS to reroute from where you are.');
  const button = byId('btn-reroute');
  if (button.disabled) return;
  button.disabled = true;
  toast('Finding the best route…');
  serial(async () => {
    try {
      const next = await api('POST', `/trips/${trip.tripId}/reroute`, {
        latitude: fix.latitude,
        longitude: fix.longitude
      });
      state.online = true;
      applyTrip(next);
      toast(`Best route now: ${duration(next.route.durationSeconds)}.`);
      render();
    } catch (error) {
      fail(error);
    } finally {
      button.disabled = false;
    }
  });
}

function keepCurrent() {
  if (state.trip.offer.reason === 'faster') state.keepUntil = Date.now() + KEEP_CURRENT_MS;
  state.trip = { ...state.trip, offer: null };
  render();
}

function endTrip() {
  const { trip } = state;
  if (!trip || !window.confirm('End this trip?')) return;
  serial(async () => {
    try {
      await api('POST', `/trips/${trip.tripId}/end`);
    } catch (error) {
      if (error.status !== 404) return fail(error);
    }
    clearTrip();
  });
}

async function resume() {
  const stored = saved('trip');
  if (!stored) return;
  try {
    const trip = await api('GET', `/trips/${stored.tripId}`);
    if (trip.status !== 'active') return save('trip', null);
    state.hospital = stored.hospital;
    applyTrip(trip);
    render();
    if (!state.watching) toggleGps();
  } catch (error) {
    if (error.status === 404) save('trip', null);
    else fail(error);
  }
}

// --- Hospitals and reports ---------------------------------------------------

const here = () => (usable(state.fix) ? state.fix : HOME);

let listRequest = 0;
/** The list covers the map, so it is shown only while a hospital is being chosen. */
const openList = (open) => byId('finder').classList.toggle('open', open);

async function loadHospitals() {
  if (state.trip && !state.changing) return;
  const from = here();
  const request = ++listRequest;
  const query = new URLSearchParams({
    latitude: from.latitude,
    longitude: from.longitude,
    q: byId('search').value.trim()
  });
  try {
    const list = await api('GET', `/hospitals?${query}`);
    if (request !== listRequest) return;
    state.online = true;
    state.listedFrom = from;
    text(
      'finder-note',
      !list.length
        ? 'No hospital matches.'
        : from === HOME
          ? 'Distances from central Vadodara until GPS is on.'
          : ''
    );
    byId('hospitals').replaceChildren(
      ...list.map((hospital) =>
        h(
          'li',
          null,
          h(
            'button',
            { type: 'button', onclick: () => choose(hospital) },
            h('strong', null, hospital.name),
            h('span', null, `${hospital.distanceKm} km straight line`),
            hospital.address && h('span', null, hospital.address)
          )
        )
      )
    );
  } catch (error) {
    fail(error);
  }
}

async function loadReports() {
  state.reportsAt = Date.now();
  const bounds = new URLSearchParams(map.bounds());
  try {
    const [reports, incidents] = await Promise.all([
      api('GET', `/reports?${bounds}`),
      api('GET', `/incidents?${bounds}`).catch(() => state.incidents)
    ]);
    state.reports = reports;
    state.incidents = incidents;
    state.online = true;
    render();
  } catch (error) {
    state.online = error.status !== 0;
  }
}

async function loadTraffic() {
  state.roadsAt = Date.now();
  try {
    state.roads = await api('GET', `/traffic?${new URLSearchParams(map.bounds())}`);
    render();
  } catch (error) {
    state.online = error.status !== 0;
  }
}

async function report(type) {
  const { fix } = state;
  if (!usable(fix) || isStale(fix)) return toast('Start GPS to report where you are.');
  if (fix.simulated) return toast('A test drive cannot report real roads.');
  try {
    const { id } = await api('POST', '/reports', {
      latitude: fix.latitude,
      longitude: fix.longitude,
      type
    });
    toast('Reported. Thank you.', async () => {
      await api('DELETE', `/reports/${id}`).then(loadReports, fail);
      state.sent = null;
    });
    state.sent = null; // ask for a way round at once
    loadReports();
  } catch (error) {
    fail(error);
  }
}

// --- GPS ---------------------------------------------------------------------

let stopWatching = () => {};

/** A phone that switches its screen off stops reporting GPS. */
let screenLock = null;
async function keepScreenOn() {
  if (!state.watching || document.visibilityState !== 'visible') return;
  if (screenLock && !screenLock.released) return;
  screenLock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
}

function onFix(fix) {
  if (!state.watching) return;
  state.gpsError = '';
  state.fix = fix;
  followRoute();
  if (state.hospital && !state.trip && usable(fix)) startTrip();
  else if (usable(fix) && distanceKm(state.listedFrom ?? HOME, fix) > LIST_MOVED_KM) {
    state.listedFrom = fix;
    loadHospitals();
  }
  render();
}

function toggleGps() {
  if (state.watching) {
    stopWatching();
    screenLock?.release().catch(() => {});
    screenLock = null;
    Object.assign(state, { watching: false, fix: null, sent: null });
    return render();
  }
  const reason = unavailableReason();
  if (reason) {
    state.gpsError = reason;
    return render();
  }
  state.gpsError = '';
  state.watching = true;
  keepScreenOn();
  stopWatching = watchPosition(onFix, ({ denied, message }) => {
    state.gpsError = message;
    if (denied) toggleGps();
    else render();
  });
  render();
}

/** The rest of the route from where the test drive is. */
const routeAhead = () =>
  state.path ? state.path.geometry.slice(snap(state.path, state.fix ?? HOME).next) : [];

function startSimulation() {
  stopWatching();
  state.watching = true;
  state.gpsError = '';
  state.sent = null;
  state.fix = null;
  const from = state.path ? pointAt(state.path, state.progress) : HOME;
  stopWatching = simulatePosition(from, routeAhead, onFix);
  render();
}

// --- Screen ------------------------------------------------------------------

function duration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const arrived = () =>
  state.hospital && usable(state.fix) && distanceKm(state.fix, state.hospital) < ARRIVED_KM;

function visibleOffer() {
  const offer = state.trip?.offer;
  return offer && !(offer.reason === 'faster' && Date.now() < state.keepUntil) ? offer : null;
}

function offerText({ reason, savingSeconds, route }) {
  if (reason === 'faster') return `Faster route: saves ${duration(savingSeconds)}.`;
  return `Road reported blocked ahead. Another way takes ${duration(route.durationSeconds)}.`;
}

function gpsLabel() {
  const { watching, fix } = state;
  if (!watching) return 'GPS off';
  if (fix?.simulated) return 'SIMULATED GPS';
  if (!fix) return 'Finding GPS';
  if (isStale(fix)) return 'GPS stale';
  return `GPS ±${Math.round(fix.accuracy)} m`;
}

function warning() {
  const { fix, watching, online, trip, offRoute, gpsError } = state;
  if (!online) return 'No connection: the route is not being updated.';
  if (!fix && gpsError) return gpsError;
  if (watching && !fix) return 'Finding your location. Allow location access if asked.';
  if (fix?.simulated) return 'Test drive: this position is simulated.';
  if (watching && fix && !usable(fix)) {
    const off =
      fix.accuracy >= 1000
        ? `${Math.round(fix.accuracy / 1000)} km`
        : `${Math.round(fix.accuracy)} m`;
    return `Location is only accurate to ${off}. Use a phone with GPS and precise location turned on.`;
  }
  if (!trip) return '';
  if (!watching) return 'GPS is off.';
  if (fix && isStale(fix)) return 'No new GPS position.';
  if (offRoute) return 'Off the route.';
  if (trip.route.blocksIgnored) return 'No way avoids the reported block. Take care.';
  return '';
}

function renderGuide() {
  const { trip, progress, hospital } = state;
  const { route, traffic } = trip;
  const done = arrived();
  const next = nextManeuver(route.steps, progress * route.distanceKm, route.distanceKm);
  setIcon(byId('turn-icon'), done ? 'flag' : next.icon);
  text('turn-title', done ? 'Arrived' : next.title);
  text('turn-distance', done ? '' : formatMeters(next.km));
  text('turn-street', done ? 'Press End trip' : next.street ? `onto ${next.street}` : '');
  text('destination-name', hospital.name);
  text('nav-distance', `${(route.distanceKm * (1 - progress)).toFixed(1)} km`);
  const eta = done ? 'Arrived' : duration(route.durationSeconds * (1 - progress));
  text('nav-eta', eta);
  const own = traffic.simulatedRoadSegments
    ? 'SIMULATED traffic: a test.'
    : traffic.tomtomRoadSegments
      ? 'Time includes TomTom live traffic.'
      : traffic.liveRoadSegments
        ? 'Time includes live traffic from ambulances.'
        : 'Time is for normal road speeds.';
  text('traffic-note', `${own} Call the hospital ahead.`);
  const offer = visibleOffer();
  show('offer', Boolean(offer));
  const wording = offer ? offerText(offer) : '';
  if (byId('offer-text').textContent !== wording) text('offer-text', wording);
}

function renderMap() {
  const { trip, path, fix, hospital, progress, offRoute } = state;
  let position = null;
  const shown = fix && fix.accuracy <= SHOWABLE_ACCURACY_M ? fix : null;
  if (state.former && Date.now() > state.former.until) state.former = null;
  if (shown) {
    // Direction of travel: the phone's while moving, else the road's, else the last one known.
    if (fix.heading !== null && fix.speed > HEADING_MPS) state.heading = fix.heading;
    else if (path && !offRoute) state.heading = pointAt(path, progress).heading;
    // On the route, the vehicle is drawn on the road itself rather than beside it.
    position =
      path && !offRoute
        ? { ...pointAt(path, progress), heading: state.heading }
        : { ...shown, heading: state.heading, next: state.next };
  } else if (path) {
    position = pointAt(path, 0);
  }
  map.show({
    key: path ? `${trip.tripId}:${path.geometry.length}:${path.length}` : position ? 'free' : '',
    path,
    position,
    accuracy: shown?.accuracy ?? null,
    driving: Boolean(shown),
    hospital: trip ? hospital : null,
    offer: visibleOffer()?.route.geometry,
    former: state.former?.geometry,
    congestion: trip?.route.congestion,
    reports: state.reports,
    incidents: state.incidents,
    roads: state.roads
  });
}

function render() {
  const { trip, fix, watching, online } = state;
  show('finder', !trip || state.changing);
  show('tomtom-credit', state.tomtom);
  show('guide', Boolean(trip) && !state.changing);
  if (trip) renderGuide();
  const moving = fix && !isStale(fix) && fix.speed !== null;
  show('nav-speed', moving);
  text('nav-speed', moving ? `${Math.round(fix.speed * 3.6)} km/h` : '');
  const message = warning();
  show('warning', Boolean(message));
  if (byId('warning-text').textContent !== message) text('warning-text', message);
  // Offered only where the device cannot say where it is.
  show('btn-simulate', Boolean(state.gpsError) || (watching && Boolean(fix) && !usable(fix)));
  byId('finder').classList.toggle('waiting', Boolean(state.hospital));
  text('gps-state', gpsLabel());
  text('net-state', online ? 'Online' : 'Offline');
  setIcon(byId('net-icon'), online ? 'wifi' : 'wifi-off');
  setIcon(byId('gps-icon'), watching ? 'pause' : 'play');
  text('gps-label', watching ? 'Stop GPS' : 'Start GPS');
  byId('btn-end').disabled = !trip;
  show('btn-reroute', Boolean(trip) && !state.changing);
  byId('btn-report').disabled = !(online && usable(fix));
  renderMap();
}

// --- Wiring ------------------------------------------------------------------

function wire() {
  byId('btn-report').addEventListener('click', () => {
    byId('report-dialog').returnValue = '';
    byId('report-dialog').showModal();
  });
  byId('report-dialog').addEventListener('close', (event) => {
    if (event.target.returnValue) report(event.target.returnValue);
  });
  let typing;
  byId('search').addEventListener('focus', () => openList(true));
  byId('search').addEventListener('keydown', (event) => event.key === 'Escape' && openList(false));
  byId('nav-map').addEventListener('pointerdown', () => {
    if (state.changing) {
      state.changing = false;
      render();
    }
    openList(false);
    byId('search').blur();
  });
  byId('search').addEventListener('input', () => {
    openList(true);
    clearTimeout(typing);
    typing = setTimeout(loadHospitals, 300);
  });
  document.addEventListener('visibilitychange', keepScreenOn);
  byId('btn-gps').addEventListener('click', toggleGps);
  byId('btn-simulate').addEventListener('click', startSimulation);
  byId('btn-change').addEventListener('click', () => {
    state.changing = true;
    render();
    loadHospitals();
    byId('search').focus();
  });
  byId('btn-end').addEventListener('click', endTrip);
  byId('btn-reroute').addEventListener('click', reroute);
  byId('offer-accept').addEventListener('click', acceptOffer);
  byId('offer-keep').addEventListener('click', keepCurrent);
  byId('btn-zoom-in').addEventListener('click', map.zoomIn);
  byId('btn-zoom-out').addEventListener('click', map.zoomOut);
  byId('btn-follow').addEventListener('click', map.recentre);
  setInterval(() => {
    sendPosition();
    if (Date.now() - state.reportsAt >= REPORTS_EVERY_MS) loadReports();
    if (Date.now() - state.roadsAt >= TRAFFIC_EVERY_MS) loadTraffic();
    // Only while somebody is looking: a hidden page would spend the allowance for nothing.
    if (Date.now() - state.tomtomAt >= TOMTOM_EVERY_MS && document.visibilityState === 'visible') {
      state.tomtomAt = Date.now();
      map.refreshTraffic();
    }
    render();
  }, 1000);
}

drawIcons();
wire();
render();
toggleGps(); // like any map app: ask for the location at once
resume().then(loadHospitals);
