// Integration setup. Runs against the docker-compose databases from the root .env, but in a separate
// `mediroute_test` database (Redis: index 1) so real keys and trips are never touched.
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import supertest from 'supertest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const TEST_DB = 'mediroute_test';

async function ensureDatabase(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (!found.rowCount) await client.query(`CREATE DATABASE ${TEST_DB}`);
  } finally {
    await client.end();
  }
}

/** Sets the environment before any application module is imported. */
export async function setup({ overrides = {}, rateLimits } = {}) {
  try {
    process.loadEnvFile(`${root}.env`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const base = new URL(process.env.DATABASE_URL);
  await ensureDatabase(base.href);
  base.pathname = `/${TEST_DB}`;
  const redis = new URL(process.env.REDIS_URL);
  redis.pathname = '/1';
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DRIVER_APP_OPEN: 'false', // whatever the developer's .env says
    TOMTOM_API_KEY: '',
    DATABASE_URL: base.href,
    REDIS_URL: redis.href,
    TRUST_PROXY: 'loopback', // the test client plays the reverse proxy to vary its address
    ...overrides,
  });

  const { migrate } = await import('../../src/config/migrate.js');
  await migrate({ log: () => {} });
  const { connectRedis, closeRedis } = await import('../../src/config/database/redis.js');
  const { closePostgres, pool } = await import('../../src/config/database/postgres.js');
  const { createApp } = await import('../../src/app.js');
  await connectRedis();
  const app = createApp({ rateLimits });

  return {
    app,
    pool,
    async teardown() {
      await Promise.allSettled([closeRedis(), closePostgres()]);
    },
  };
}

export const randomIp = () => `198.51.${randomInt(0, 255)}.${randomInt(1, 255)}`;

/** `call(method, path, {body, headers, ip})` returns the supertest response. */
export function client(app) {
  const ip = randomIp();
  return (method, path, { body, headers = {}, ip: from = ip } = {}) => {
    let request = supertest(app)[method](path).set('X-Forwarded-For', from);
    for (const [name, value] of Object.entries(headers)) request = request.set(name, value);
    return body === undefined ? request : request.send(body);
  };
}

export function expectStatus(response, status) {
  if (response.status !== status) {
    throw new Error(`expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`);
  }
  return response.body.data;
}
