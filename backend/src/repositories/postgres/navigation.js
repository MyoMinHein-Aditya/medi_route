import { pool } from '../../config/database/postgres.js';
import { many, one } from './sql.js';

export async function insertClient({ name, keyHash, simulated = false }, db = pool) {
  return one(
    await db.query('INSERT INTO nav_clients (name, key_hash, simulated) VALUES ($1, $2, $3) RETURNING id, name', [
      name,
      keyHash,
      simulated,
    ]),
  );
}

/** The one client that stands for the website. Its hash is no SHA-256, so no key can match it. */
let driverApp = null; // the row never changes, and every request from the website needs it

export async function driverAppClient(db = pool) {
  if (driverApp) return driverApp;
  await db.query("INSERT INTO nav_clients (name, key_hash) VALUES ('Driver app', 'driver-app') ON CONFLICT DO NOTHING");
  driverApp = await findClientByKeyHash('driver-app', db);
  return driverApp;
}

export async function findClientByKeyHash(keyHash, db = pool) {
  return one(await db.query('SELECT id, name, simulated FROM nav_clients WHERE key_hash = $1 AND active', [keyHash]));
}

export async function insertTrip(trip, db = pool) {
  return one(
    await db.query(
      `INSERT INTO nav_trips (client_id, origin, destination, state)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [trip.clientId, trip.origin, trip.destination, trip.state],
    ),
  );
}

/** Every trip read is scoped to the company that created it. */
export async function findTrip(clientId, tripId, { lock } = {}, db = pool) {
  return one(
    await db.query(`SELECT * FROM nav_trips WHERE client_id = $1 AND id = $2 ${lock ? 'FOR UPDATE' : ''}`, [
      clientId,
      tripId,
    ]),
  );
}

/** For the traffic simulator: the trip a real vehicle most recently reported from. */
export async function findLatestRealTrip(db = pool) {
  return one(
    await db.query(
      `SELECT t.origin, t.state FROM nav_trips t JOIN nav_clients c ON c.id = t.client_id
        WHERE t.status = 'active' AND NOT c.simulated AND t.updated_at > now() - interval '10 minutes'
        ORDER BY t.updated_at DESC LIMIT 1`,
    ),
  );
}

export async function updateTrip(tripId, { state, status }, db = pool) {
  await db.query(
    `UPDATE nav_trips SET state = COALESCE($2, state), status = COALESCE($3, status), updated_at = now()
      WHERE id = $1`,
    [tripId, state ?? null, status ?? null],
  );
}

export async function insertReport(report, db = pool) {
  return one(
    await db.query(
      `INSERT INTO road_reports (client_id, latitude, longitude, type, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
       RETURNING id, latitude, longitude, type, expires_at`,
      [report.clientId, report.latitude, report.longitude, report.type, report.minutes],
    ),
  );
}

export async function listActiveReports({ south, north, west, east }, limit = 500, db = pool) {
  return many(
    await db.query(
      `SELECT id, latitude, longitude, type, expires_at FROM road_reports
        WHERE expires_at > now() AND latitude BETWEEN $1 AND $2 AND longitude BETWEEN $3 AND $4
        ORDER BY created_at DESC LIMIT $5`,
      [south, north, west, east, limit],
    ),
  );
}

/** A company can only withdraw its own report. */
export async function expireReport(clientId, reportId, db = pool) {
  const result = await db.query(
    'UPDATE road_reports SET expires_at = now() WHERE client_id = $1 AND id = $2 AND expires_at > now()',
    [clientId, reportId],
  );
  return result.rowCount === 1;
}
