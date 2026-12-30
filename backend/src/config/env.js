import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Local runs read the repo-root .env; containers pass real environment variables.
// Variables already present in the environment are not overridden.
try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const positiveInt = (fallback) => z.coerce.number().int().positive().default(fallback);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: positiveInt(4000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.string().min(1),
  // Address(es) of the reverse proxy whose X-Forwarded-For is believed. Unset: none.
  TRUST_PROXY: z.string().min(1).optional(),
  // Valhalla server for the routing API.
  VALHALLA_URL: z.url().default('http://localhost:8002'),
  // Valhalla's live-speed file. Unset: routes use normal road speeds only.
  TRAFFIC_TAR_PATH: z.string().min(1).optional(),
  // Different trips that must report a road before its live speed is used.
  TRAFFIC_MIN_VEHICLES: positiveInt(2),
  // 'true': requests without a key are treated as the service's own website. A wrong key is still refused.
  DRIVER_APP_OPEN: z.enum(['true', 'false']).default('false'),
  // TomTom live traffic on the driver map. Unset: the map shows only the service's own traffic.
  TOMTOM_API_KEY: z.string().min(1).optional(),
  TOMTOM_URL: z.url().default('https://api.tomtom.com'),
  // Tiles asked from TomTom in a calendar month before the layer switches off (free allowance: 200,000).
  TOMTOM_MONTHLY_TILE_LIMIT: positiveInt(190_000),
  // Road-speed requests to TomTom in a calendar month before routes stop using it (free allowance: 20,000).
  TOMTOM_MONTHLY_SEGMENT_LIMIT: positiveInt(19_000),
  TOMTOM_MONTHLY_INCIDENT_LIMIT: positiveInt(19_000),
  // Hospital list exported from OpenStreetMap by scripts/prepare-routing.ps1.
  HOSPITALS_PATH: z
    .string()
    .min(1)
    .default(fileURLToPath(new URL('../../../routing-data/valhalla/hospitals.geojsonseq', import.meta.url))),
});

// Empty strings (e.g. `VAR=` in .env or compose) count as unset.
const provided = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''));
const parsed = schema.safeParse(provided);

if (!parsed.success) {
  // Report variable names and rules only, never values.
  const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  throw new Error(`Invalid environment configuration: ${problems.join('; ')}`);
}

export const env = Object.freeze(parsed.data);
