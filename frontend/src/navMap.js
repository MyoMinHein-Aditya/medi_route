// Flat Leaflet map for the driver: route, live traffic, vehicle and hospital. While following a trip it
// turns so the direction of travel points up, by rotating the map element (Leaflet has no rotation).
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { h } from './dom.js';

const TILE_URL =
  import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const HOME = [22.3072, 73.1812]; // Vadodara: where the service operates for now

const FOLLOW_ZOOM = 16;
const TRAFFIC = { free: '#1a73e8', slow: '#f5b400', heavy: '#d93a45' };
const AHEAD = { color: TRAFFIC.free, weight: 7, opacity: 0.95 };
const BEHIND = { color: '#8a9aa8', weight: 6, opacity: 0.8 };
const GLIDE_MS = 900; // a little under the time between two fixes
const GLIDE_LIMIT = 0.003; // degrees: further than this is a jump, not movement

const icon = (element, size) =>
  L.divIcon({ html: element, className: 'drv-marker', iconSize: [size, size] });

export function createNavMap(container, { onTomTom } = {}) {
  // The attribution is in the page: inside a turned map it would leave the screen.
  const map = L.map(container, { zoomControl: false, attributionControl: false }).setView(HOME, 13);
  L.tileLayer(TILE_URL, { maxZoom: 19 }).addTo(map);
  const screen = container.parentElement;

  // TomTom's traffic, under our own lines. It reports whether any of it could be shown.
  let shown = false;
  const tomtom = L.tileLayer('/v1/nav/traffic-tiles/{z}/{x}/{y}', {
    tileSize: 512,
    zoomOffset: -1,
    maxZoom: 19
  });
  tomtom.on('loading', () => (shown = false));
  tomtom.on('tileload', () => {
    shown = true;
    onTomTom?.(true);
  });
  tomtom.on('load', () => onTomTom?.(shown));
  tomtom.addTo(map);

  // The route the driver had before the last change.
  const former = L.polyline([], {
    color: '#7b4bb7',
    weight: 4,
    opacity: 0.7,
    dashArray: '2 8'
  }).addTo(map);
  const casing = L.polyline([], { color: '#fff', weight: 11 }).addTo(map);
  const behind = L.polyline([], BEHIND).addTo(map);
  const ahead = L.polyline([], AHEAD).addTo(map);

  const jams = L.layerGroup().addTo(map); // the slow and jammed parts of the route
  const traffic = L.layerGroup().addTo(map);
  const offered = L.polyline([], { color: '#0b2a44', weight: 5, dashArray: '8 10' }).addTo(map);
  const blocks = L.layerGroup().addTo(map);
  const incidents = L.layerGroup().addTo(map); // TomTom's closures, accidents and jams
  const arrow = h('span', { class: 'drv-arrow' });
  const spread = L.circle(HOME, { radius: 0, weight: 1, color: '#0f8b8d', fillOpacity: 0.12 });
  const unit = L.marker(HOME, {
    icon: icon(arrow, 34),
    zIndexOffset: 500,
    keyboard: false
  });
  const hospital = L.marker(HOME, { icon: icon(h('span', { class: 'drv-hospital' }, '+'), 34) });
  // Leaflet renders tooltip strings as HTML, so the name goes in as an element with text only.
  const hospitalName = h('span', null);
  hospital.bindTooltip(hospitalName, { permanent: true, direction: 'right', offset: [16, 0] });

  /** Padding that keeps the route out from under the instruction and status cards. */
  function clearOfCards() {
    const { clientWidth, clientHeight } = screen;
    const card = document.querySelector('.drv-turn:not(.hidden)').getBoundingClientRect();
    const bar = document.querySelector('.drv-bottom').getBoundingClientRect();
    // A narrow card sits beside the route; a full-width one sits above it.
    const below = clientHeight - bar.top + 20;
    return card.width < clientWidth / 2
      ? { paddingTopLeft: [card.right + 30, 60], paddingBottomRight: [70, below] }
      : { paddingTopLeft: [30, card.bottom + 20], paddingBottomRight: [60, below] };
  }

  let bearing = null; // degrees the map is turned by; null: north up
  let turn = 0; // the same, unwrapped so that 359 to 0 does not spin the map round

  let shaped = ''; // the screen size the turned map was made for

  /** Turns the map so `heading` points up, or back to north with `null`. */
  function face(heading) {
    const turned = heading !== null;
    // A turned map must cover the screen's corners: a square as wide as the diagonal.
    const side = turned ? Math.ceil(Math.hypot(screen.clientWidth, screen.clientHeight)) : 0;
    // Checked every time: the screen changes size when the phone is turned on its side.
    const shape = turned ? `${side}:${screen.clientWidth}` : '';
    if (shape !== shaped) {
      shaped = shape;
      Object.assign(container.style, {
        inset: turned ? 'auto' : '',
        width: turned ? `${side}px` : '',
        height: turned ? `${side}px` : '',
        left: turned ? `${(screen.clientWidth - side) / 2}px` : '',
        top: turned ? `${(screen.clientHeight - side) / 2}px` : ''
      });
      container.classList.toggle('turned', turned);
      map.invalidateSize({ animate: false });
    }
    bearing = heading;
    turn = turned ? turn + ((((heading - turn) % 360) + 540) % 360) - 180 : 0;
    container.style.transform = turned ? `rotate(${-turn}deg)` : '';
    container.style.setProperty('--turn', `${turn}deg`);
  }

  /** Centres the vehicle in the part of the screen the cards leave open. */
  function centreOn({ latitude, longitude }, zoom) {
    const { paddingTopLeft: from, paddingBottomRight: to } = clearOfCards();
    const x = (from[0] - to[0]) / 2;
    const y = (from[1] - to[1]) / 2;
    const angle = ((bearing ?? 0) * Math.PI) / 180;
    // The offset is measured on the screen; the map may be turned under it.
    const offset = L.point(
      x * Math.cos(angle) - y * Math.sin(angle),
      x * Math.sin(angle) + y * Math.cos(angle)
    );
    const centre = map.unproject(map.project([latitude, longitude], zoom).subtract(offset), zoom);
    map.setView(centre, zoom, { animate: false });
  }

  let follow = true;
  let framed = '';
  let position = null;
  map.on('dragstart', () => (follow = false));
  // Dragging and pinching only work on an upright map, so touching it goes back to north up.
  for (const type of ['pointerdown', 'wheel']) {
    container.addEventListener(
      type,
      () => {
        if (bearing === null) return;
        follow = false;
        face(null);
      },
      { capture: true, passive: true }
    );
  }

  const place = (marker, at) => {
    if (!at) return marker.remove();
    marker.setLatLng([at.latitude, at.longitude]).addTo(map);
  };

  const latLng = (p) => (Array.isArray(p) ? p : [p.latitude, p.longitude]);

  // Layers are rebuilt only when their data changes, not on every tick.
  const drawn = {};
  const changedIn = (name, value) => drawn[name] !== value && ((drawn[name] = value), true);

  /** Puts the vehicle, the travelled and remaining route, and the camera where they belong. */
  function draw(at, scene) {
    const { path, driving } = scene;
    const line = path?.geometry ?? [];
    place(unit, at);
    place(spread, scene.accuracy ? at : null);
    if (scene.accuracy) spread.setRadius(scene.accuracy);
    const passed = at && path ? [...line.slice(0, at.next), at] : [];
    const rest = at && path ? [at, ...line.slice(at.next)] : line;
    behind.setLatLngs(passed.map(latLng));
    ahead.setLatLngs(rest.map(latLng));
    if (at) arrow.style.transform = `rotate(${at.heading ?? 0}deg)`;
    if (driving && follow && at) {
      face(path ? (at.heading ?? 0) : null);
      centreOn(at, Math.max(map.getZoom(), FOLLOW_ZOOM));
    }
  }

  let frame = 0;
  let shownAt = null; // where the vehicle is drawn now
  /** Moves the vehicle to its new place over a moment instead of jumping there. */
  function glide(scene) {
    const to = scene.position;
    cancelAnimationFrame(frame);
    const from = shownAt;
    const far =
      !from ||
      !to ||
      Math.abs(to.latitude - from.latitude) + Math.abs(to.longitude - from.longitude) > GLIDE_LIMIT;
    if (far || document.visibilityState !== 'visible') {
      shownAt = to;
      return draw(to, scene);
    }
    const started = performance.now();
    const step = (now) => {
      const t = Math.min(1, Math.max(0, (now - started) / GLIDE_MS));
      shownAt = {
        ...to,
        latitude: from.latitude + (to.latitude - from.latitude) * t,
        longitude: from.longitude + (to.longitude - from.longitude) * t
      };
      draw(shownAt, scene);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    step(started);
  }

  let moved = '';
  return {
    refreshTraffic: () => tomtom.redraw(),
    /** scene: { key, path, position, accuracy, driving, hospital, offer, former, reports, roads } */
    show(scene) {
      const { path, key } = scene;
      position = scene.position;
      place(hospital, scene.hospital);
      hospitalName.textContent = scene.hospital?.name ?? '';
      const line = path?.geometry ?? [];
      if (changedIn('path', path)) casing.setLatLngs(line);
      if (changedIn('offer', scene.offer)) offered.setLatLngs(scene.offer ?? []);
      if (changedIn('former', scene.former)) former.setLatLngs(scene.former ?? []);

      if (changedIn('congestion', scene.congestion)) {
        jams.clearLayers();
        for (const stretch of scene.congestion ?? []) {
          L.polyline(stretch.path, { color: TRAFFIC[stretch.level], weight: 7 }).addTo(jams);
        }
      }

      if (changedIn('roads', scene.roads)) {
        traffic.clearLayers();
        for (const road of scene.roads) {
          L.polyline(road.path, { color: TRAFFIC[road.level], weight: 5 }).addTo(traffic);
        }
      }
      if (changedIn('reports', scene.reports)) {
        blocks.clearLayers();
        for (const report of scene.reports) {
          L.circleMarker(latLng(report), { radius: 9, color: '#fff', weight: 3, fillOpacity: 1 })
            .setStyle({ fillColor: '#d93a45' })
            .bindTooltip(h('span', null, report.type.replace('_', ' ')))
            .addTo(blocks);
        }
      }

      if (changedIn('incidents', scene.incidents)) {
        incidents.clearLayers();
        for (const item of scene.incidents ?? []) {
          const label = item.from ? `${item.description} (${item.from})` : item.description;
          L.circleMarker(latLng(item), { radius: 8, color: '#fff', weight: 2, fillOpacity: 0.95 })
            .setStyle({ fillColor: '#f08c00' })
            .bindTooltip(h('span', null, label))
            .addTo(incidents);
        }
      }

      // A new route shows the whole trip once; driving then follows the vehicle.
      if (key !== framed && position) {
        framed = key;
        follow = true;
        face(null);
        if (line.length) {
          // No animation: it does not finish while the page is in the background.
          map.fitBounds(line, { ...clearOfCards(), animate: false });
        } else {
          map.setView(latLng(position), FOLLOW_ZOOM - 1, { animate: false });
        }
        moved = '';
      }
      const now =
        position &&
        `${position.latitude},${position.longitude},${position.heading},${path?.length}`;
      if (now !== moved) {
        // The first drawing of a new route keeps the overview.
        const overview = moved === '' && path;
        moved = now;
        glide(overview ? { ...scene, driving: false } : scene);
      }
    },
    bounds() {
      const b = map.getBounds();
      return { south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() };
    },
    zoomIn: () => map.zoomIn(),
    zoomOut: () => map.zoomOut(),
    recentre() {
      follow = true;
      if (position) centreOn(position, FOLLOW_ZOOM);
    }
  };
}
