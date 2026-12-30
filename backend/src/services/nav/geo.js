const R = 6_371_000;
const radians = (degrees) => (degrees * Math.PI) / 180;

export function metres(a, b) {
  const lat = radians(b.latitude - a.latitude);
  const lon = radians(b.longitude - a.longitude);
  const h =
    Math.sin(lat / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(lon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Valhalla encoded polyline (six decimals) to `[latitude, longitude]` pairs. */
export function decodePolyline(encoded) {
  const points = [];
  const position = [0, 0];
  let i = 0;
  while (i < encoded.length) {
    for (const axis of [0, 1]) {
      let result = 0;
      let shift = 0;
      let byte;
      do {
        byte = encoded.charCodeAt(i++) - 63;
        result |= (byte & 31) << shift;
        shift += 5;
      } while (byte >= 32);
      position[axis] += result & 1 ? ~(result >> 1) : result >> 1;
    }
    points.push([position[0] / 1e6, position[1] / 1e6]);
  }
  return points;
}

/** Distance from a point to a `[lat, lng]` line, and the index of the nearest segment. */
export function nearestOnLine(point, line) {
  const scaleY = (Math.PI / 180) * R;
  const scaleX = scaleY * Math.cos(radians(point.latitude));
  const xy = ([lat, lng]) => [(lng - point.longitude) * scaleX, (lat - point.latitude) * scaleY];
  let best = { distance: Infinity, segment: 0 };
  for (let i = 0; i + 1 < line.length; i += 1) {
    const [ax, ay] = xy(line[i]);
    const [bx, by] = xy(line[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
    const distance = Math.hypot(ax + t * dx, ay + t * dy);
    if (distance < best.distance) best = { distance, segment: i };
  }
  return best;
}

export const lineMetres = (line) =>
  line
    .slice(1)
    .reduce(
      (sum, [lat, lng], i) =>
        sum + metres({ latitude: line[i][0], longitude: line[i][1] }, { latitude: lat, longitude: lng }),
      0,
    );

/** Up to `count` evenly spaced interior points, at least `spacing` metres of line apart. */
export function viaPoints(line, count = 18, spacing = 400) {
  const along = [0];
  for (let i = 1; i < line.length; i += 1) {
    const [a, b] = [line[i - 1], line[i]];
    along.push(
      along[i - 1] + metres({ latitude: a[0], longitude: a[1] }, { latitude: b[0], longitude: b[1] }),
    );
  }
  const total = along.at(-1);
  const n = Math.min(count, Math.floor(total / spacing) - 1);
  const points = [];
  let index = 0;
  for (let k = 1; k <= n; k += 1) {
    const target = (total * k) / (n + 1);
    while (along[index] < target) index += 1;
    points.push({ latitude: line[index][0], longitude: line[index][1] });
  }
  return points;
}
