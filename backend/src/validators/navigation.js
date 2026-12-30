import { z } from 'zod';
import { idParams, latitude, longitude } from './common.js';

const point = z.strictObject({ latitude, longitude });

export const route = { body: z.strictObject({ origin: point, destination: point }) };
export const byId = { params: idParams };
export const position = {
  params: idParams,
  body: z.strictObject({
    latitude,
    longitude,
    accuracy: z.number().min(0).max(100_000).optional(),
    speedKph: z.number().min(0).max(300).optional(),
    simulated: z.boolean().optional(), // a test drive, not a real GPS
  }),
};
export const reroute = { params: idParams, body: point };
export const accept = { params: idParams, body: z.strictObject({ offerId: z.guid() }) };
export const report = {
  body: z.strictObject({
    latitude,
    longitude,
    type: z.enum(['road_blocked', 'accident', 'flooded']),
    minutes: z.number().int().min(5).max(24 * 60).default(60),
  }),
};
const degree = (limit) => z.coerce.number().min(-limit).max(limit);
export const hospitals = {
  query: z.strictObject({
    latitude: degree(90),
    longitude: degree(180),
    q: z.string().trim().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
};
const index = z.coerce.number().int().min(0);
export const tile = {
  params: z
    .object({ z: index.max(21), x: index, y: index })
    .refine((t) => t.x < 2 ** t.z && t.y < 2 ** t.z, 'No such tile.'),
};
export const reportArea = {
  query: z.strictObject({ south: degree(90), north: degree(90), west: degree(180), east: degree(180) }),
};
