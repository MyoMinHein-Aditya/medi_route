import { randomUUID } from 'node:crypto';
import * as navigation from '../../repositories/postgres/navigation.js';
import { conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { AMBULANCE } from './costing.js';
import { lineMetres, metres, nearestOnLine, viaPoints } from './geo.js';
import { BLOCK_NEAR_M, OFF_ROUTE_FIXES, OFF_ROUTE_M, RECHECK_MS, offerReason } from './rerouteRule.js';
import { blockingIncidents } from './tomtomClient.js';
import * as tomtom from './tomtomSpeeds.js';
import * as traffic from './trafficService.js';
import * as router from './valhallaClient.js';

const AREA_PAD_DEGREES = 0.05;
const MAX_ACCURACY_M = 150;
const SAMPLE_MIN_S = 3;
const SAMPLE_MAX_S = 60;
const SAMPLE_MAX_KPH = 150;
const ENDPOINT_M = 150; // standing at the pickup or hospital is not congestion
const SAME_ROAD_M = 20;
const AT_END_M = 60;

function areaAround(...points) {
  const lats = points.map((p) => p.latitude);
  const lngs = points.map((p) => p.longitude);
  return {
    south: Math.min(...lats) - AREA_PAD_DEGREES,
    north: Math.max(...lats) + AREA_PAD_DEGREES,
    west: Math.min(...lngs) - AREA_PAD_DEGREES,
    east: Math.max(...lngs) + AREA_PAD_DEGREES,
  };
}

const trafficNote = () => {
  const { enabled, liveRoadSegments, simulatedRoadSegments, tomtomRoadSegments } = traffic.status();
  return {
    liveTraffic: enabled,
    liveRoadSegments,
    simulatedRoadSegments,
    tomtomRoadSegments,
    note: 'Roads without recent traffic data use normal road speeds.',
  };
};

/** What to drive round: ambulance crews' reports, and TomTom's closures, floods and accidents. */
async function activeBlocks(area) {
  const [reports, external] = await Promise.all([navigation.listActiveReports(area), blockingIncidents(area)]);
  return [...reports, ...external];
}

/** Fastest route that avoids reported blocks; if none exists, says that the blocks were ignored. */
async function fastest(from, to, reported) {
  // A block where the ambulance stands, or at the hospital's door, cannot be driven round: avoiding it
  // would leave no route at all, and then every other block would be ignored with it.
  const blocks = reported.filter((block) => metres(block, from) > AT_END_M && metres(block, to) > AT_END_M);
  try {
    return { ...(await router.route([from, to], AMBULANCE, { avoid: blocks })), blocksIgnored: false };
  } catch (error) {
    if (error.code !== 'NO_ROUTE' || !blocks.length) throw error;
    return { ...(await router.route([from, to], AMBULANCE)), blocksIgnored: true };
  }
}

/** The fastest route once the traffic on the roads it wants to use has been looked up. */
async function bestRoute(from, to, blocks) {
  const first = await fastest(from, to, blocks);
  await tomtom.refresh(first.geometry);
  let best = await fastest(from, to, blocks);
  if (String(best.geometry) !== String(first.geometry)) {
    // The traffic moved it to other roads: look those up too before trusting it.
    await tomtom.refresh(best.geometry);
    best = await fastest(from, to, blocks);
  }
  return best;
}

async function findRoute(origin, destination) {
  const blocks = await activeBlocks(areaAround(origin, destination));
  return bestRoute(origin, destination, blocks);
}

export async function planRoute({ origin, destination }) {
  const route = await coloured(await findRoute(origin, destination));
  return { ...route, traffic: trafficNote() };
}

/** A route with its slow stretches, as traffic is now. */
async function coloured(route) {
  const busy = traffic.status();
  const any = busy.liveRoadSegments + busy.tomtomRoadSegments > 0;
  const edges = any ? await router.matchShape(route.geometry) : [];
  return { ...route, congestion: await traffic.congestion(edges) };
}

const present = async (trip, state = trip.state) => ({
  tripId: trip.id,
  status: trip.status,
  destination: trip.destination,
  route: await coloured(state.route),
  offer: state.offer,
  traffic: trafficNote(),
});

export async function startTrip(clientId, { origin, destination }) {
  const route = await findRoute(origin, destination);
  const state = { route, offer: null, offRouteFixes: 0, checkedAt: Date.now(), last: null };
  return present(await navigation.insertTrip({ clientId, origin, destination, state }));
}

async function ownTrip(clientId, tripId) {
  const trip = await navigation.findTrip(clientId, tripId);
  if (!trip) throw notFound('Trip');
  return trip;
}

export const getTrip = async (clientId, tripId) => present(await ownTrip(clientId, tripId));

/** Turns one movement into a speed for the roads it covered. Failures never affect the driver. */
async function learnSpeed(trip, last, position, simulated) {
  const seconds = (position.at - (last?.at ?? 0)) / 1000;
  if (seconds < SAMPLE_MIN_S || seconds > SAMPLE_MAX_S) return last?.edges ?? [];
  if ([trip.origin, trip.destination].some((end) => metres(end, position) < ENDPOINT_M)) return [];
  const moved = metres(last, position);
  const kph = position.speedKph ?? (moved / seconds) * 3.6;
  if (kph > SAMPLE_MAX_KPH) return [];
  // Too little movement to match a road: a stopped vehicle is still on the one it was last on.
  const segments =
    moved > 10 ? await router.matchEdges(last, position) : (last.edges ?? []).map((id) => ({ id }));
  try {
    await traffic.recordSpeed(segments, trip.id, { kph: Math.max(kph, 2), simulated });
  } catch (error) {
    logger.warn('speed sample not recorded', { error: error.message });
  }
  return segments.map((segment) => segment.id);
}

export async function addPosition({ id: clientId, simulated }, tripId, input) {
  const trip = await ownTrip(clientId, tripId);
  if (trip.status !== 'active') throw conflict('This trip has ended.');
  const now = Date.now();
  const state = { ...trip.state };
  const accuracy = input.accuracy ?? 0;
  if (accuracy > MAX_ACCURACY_M) return { ...(await present(trip)), ignored: 'accuracy', changed: false };

  const position = { ...input, at: now };
  const line = state.route.geometry;
  const nearest = nearestOnLine(position, line);
  const offRoute = nearest.distance > OFF_ROUTE_M + accuracy;
  state.offRouteFixes = offRoute ? state.offRouteFixes + 1 : 0;
  state.last = {
    latitude: position.latitude,
    longitude: position.longitude,
    at: now,
    // A simulated drive must never be learned as traffic.
    edges: input.simulated ? [] : await learnSpeed(trip, state.last, position, simulated),
  };

  const blocks = await activeBlocks(areaAround(position, trip.destination));
  const remaining = [[position.latitude, position.longitude], ...line.slice(nearest.segment + 1)];
  const blockedAhead = blocks.some(
    (b) => metres(b, position) > AT_END_M && nearestOnLine(b, remaining).distance < BLOCK_NEAR_M,
  );
  let changed = false;
  let routingUnavailable = false;

  try {
    if (state.offRouteFixes >= OFF_ROUTE_FIXES) {
      // The old route no longer applies, so there is nothing for the driver to choose between.
      state.route = await bestRoute(position, trip.destination, blocks);
      Object.assign(state, { offer: null, offRouteFixes: 0, checkedAt: now });
      changed = true;
    } else if (!offRoute && (now - state.checkedAt >= RECHECK_MS || (blockedAhead && !state.offer && !state.route.blocksIgnored))) {
      state.checkedAt = now;
      await tomtom.refresh(remaining);
      const best = await bestRoute(position, trip.destination, blocks);
      let currentSeconds = null;
      try {
        const current = await router.route([position, trip.destination], AMBULANCE, {
          via: viaPoints(remaining),
        });
        currentSeconds = current.durationSeconds;
      } catch (error) {
        if (error.code !== 'NO_ROUTE') throw error;
      }
      // Keep the arrival time honest: `durationSeconds` is the whole route at the speeds seen now.
      const share = lineMetres(remaining) / lineMetres(line);
      if (currentSeconds !== null && share > 0.05) {
        state.route = { ...state.route, durationSeconds: Math.round(currentSeconds / Math.min(1, share)) };
      }
      const reason = offerReason({
      currentSeconds,
      bestSeconds: best.durationSeconds,
      blockedAhead: blockedAhead && !best.blocksIgnored, // only if there is a way round
    });
      // A report on a neighbouring road can leave the best route unchanged: nothing to offer then.
      const same = best.geometry.every(
        ([lat, lng]) => nearestOnLine({ latitude: lat, longitude: lng }, remaining).distance < SAME_ROAD_M,
      );
      state.offer =
        reason && !same
          ? {
              offerId: randomUUID(),
              reason,
              savingSeconds: currentSeconds === null ? null : currentSeconds - best.durationSeconds,
              route: best,
            }
          : null;
    }
  } catch (error) {
    // The driver keeps the route they have until the router answers again.
    if (error.code !== 'ROUTING_UNAVAILABLE') throw error;
    routingUnavailable = true;
  }

  await navigation.updateTrip(trip.id, { state });
  return { ...(await present(trip, state)), offRoute, changed, routingUnavailable };
}

/** The driver asked: the best route from where they are now, whatever the re-check rules say. */
export async function reroute(clientId, tripId, position) {
  const trip = await ownTrip(clientId, tripId);
  if (trip.status !== 'active') throw conflict('This trip has ended.');
  const route = await findRoute(position, trip.destination);
  const state = { ...trip.state, route, offer: null, offRouteFixes: 0, checkedAt: Date.now() };
  await navigation.updateTrip(trip.id, { state });
  return present(trip, state);
}

export async function acceptOffer(clientId, tripId, offerId) {
  const trip = await ownTrip(clientId, tripId);
  const { offer } = trip.state;
  if (trip.status !== 'active' || offer?.offerId !== offerId) {
    throw conflict('That route offer is no longer available.');
  }
  const state = { ...trip.state, route: offer.route, offer: null, offRouteFixes: 0 };
  await navigation.updateTrip(trip.id, { state });
  return present(trip, state);
}

export async function endTrip({ id: clientId, simulated }, tripId) {
  const trip = await ownTrip(clientId, tripId);
  await navigation.updateTrip(trip.id, { status: 'ended' });
  if (simulated) await traffic.forgetTrip(trip.id);
  return { tripId, status: 'ended' };
}

export const addReport = (clientId, report) => navigation.insertReport({ ...report, clientId });

export const listTraffic = (area) => traffic.roads(area);

export const listReports = (area) => navigation.listActiveReports(area);

export async function removeReport(clientId, reportId) {
  if (!(await navigation.expireReport(clientId, reportId))) throw notFound('Report');
  return { id: reportId, removed: true };
}
