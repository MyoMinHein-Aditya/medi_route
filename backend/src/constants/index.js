export const ERROR_STATUS = Object.freeze({
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NO_ROUTE: 422,
  RATE_LIMITED: 429,
  ROUTING_UNAVAILABLE: 503,
  HOSPITALS_UNAVAILABLE: 503,
  TRAFFIC_UNAVAILABLE: 503,
  INTERNAL: 500,
});

/** Per-window request ceilings; `createApp({ rateLimits })` can override them. */
export const RATE_LIMITS = Object.freeze({
  // One company key carries its whole fleet, and a whole fleet can sit behind one address.
  navClient: { max: 6000, windowSeconds: 60 },
  navAddress: { max: 12000, windowSeconds: 60 },
});
