// The device's position, and what it is good enough for.
import { distanceKm } from './geo.js';

export const MAX_ACCURACY_M = 150; // laptops on Wi-Fi manage about 100 m // worse fixes are shown but neither sent nor navigated by
export const STALE_MS = 30_000;
const MOVING_EVERY_MS = 3500; // the server measures road speed between positions at least 3 s apart
const STANDING_EVERY_MS = 10_000;
const STANDING_MPS = 0.5;
const MAX_MPS = 50; // 180 km/h: a bigger step than this is the device guessing, not the ambulance moving

export const usable = (fix) => Boolean(fix) && fix.accuracy <= MAX_ACCURACY_M;
export const isStale = (fix, now = Date.now()) => Boolean(fix) && now - fix.at > STALE_MS;

/**
 * Whether `fix` can follow the `last` one that was believed. Phones mix satellite positions with rough
 * network guesses, which would throw the vehicle across the map. Once the last one is stale, anything goes.
 */
export function believable(fix, last) {
  if (!usable(last) || fix.at - last.at > STALE_MS) return true;
  if (!usable(fix)) return false;
  const moved = distanceKm(last, fix) * 1000 - fix.accuracy - last.accuracy;
  return moved <= (MAX_MPS * Math.max(1000, fix.at - last.at)) / 1000;
}

/**
 * Whether to send `fix`; `last` is `{at, sentAt}` of the previous one. A fix is repeated only when it
 * says the vehicle is standing: repeating one without a speed would look like a traffic jam.
 */
export function shouldSend(fix, last, now = Date.now()) {
  if (!usable(fix) || isStale(fix, now)) return false;
  if (!last) return true;
  const since = now - last.sentAt;
  if (fix.at > last.at) return since >= MOVING_EVERY_MS;
  return fix.speed !== null && fix.speed < STANDING_MPS && since >= STANDING_EVERY_MS;
}

const finite = (value) => (Number.isFinite(value) ? value : null);

/** Why tracking cannot start on this page, or null. */
export function unavailableReason() {
  if (!window.isSecureContext) return 'GPS needs an https address (or localhost).';
  if (!navigator.geolocation) return 'This device has no GPS or location service.';
  return null;
}

/** Calls back with each position until the returned function is called. */
export function watchPosition(onFix, onError) {
  const id = navigator.geolocation.watchPosition(
    ({ coords }) =>
      onFix({
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        speed: finite(coords.speed),
        heading: finite(coords.heading),
        at: Date.now()
      }),
    (error) =>
      onError({
        denied: error.code === error.PERMISSION_DENIED,
        message:
          error.code === error.PERMISSION_DENIED
            ? 'Location is blocked. Allow it for this site (icon beside the address) and for the browser in your phone or computer settings, then press Start GPS.'
            : error.code === error.TIMEOUT
              ? 'No location yet. Turn location on, and move near a window or outside.'
              : 'This device cannot find its location. Check that location is turned on.'
      }),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20_000 }
  );
  return () => navigator.geolocation.clearWatch(id);
}

const TEST_KPH = 30;
const TEST_EVERY_MS = 1000;

/**
 * A test drive for a device without GPS: starts at `from` and follows whatever line `ahead()` returns
 * (the rest of the route, from the present position). Fixes are marked simulated.
 */
export function simulatePosition(from, ahead, onFix) {
  let at = { latitude: from.latitude, longitude: from.longitude };
  const step = () => {
    let left = (TEST_KPH / 3.6) * (TEST_EVERY_MS / 1000); // metres to move this time
    let heading = null;
    let moved = false;
    for (const [latitude, longitude] of ahead()) {
      const north = (latitude - at.latitude) * 111_195;
      const east = (longitude - at.longitude) * 111_195 * Math.cos((at.latitude * Math.PI) / 180);
      const span = Math.hypot(north, east);
      if (span < 0.5) continue;
      heading = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
      moved = true;
      const share = Math.min(1, left / span);
      at = {
        latitude: at.latitude + (latitude - at.latitude) * share,
        longitude: at.longitude + (longitude - at.longitude) * share
      };
      left -= span * share;
      if (left <= 0) break;
    }
    onFix({
      ...at,
      accuracy: 5,
      speed: moved ? TEST_KPH / 3.6 : 0,
      heading,
      at: Date.now(),
      simulated: true
    });
  };
  step();
  const timer = setInterval(step, TEST_EVERY_MS);
  return () => clearInterval(timer);
}
