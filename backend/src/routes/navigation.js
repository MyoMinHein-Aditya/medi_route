import express, { Router } from 'express';
import { apiKey } from '../middlewares/apiKey.js';
import { rateLimiter } from '../middlewares/rateLimiter.js';
import { validateRequest } from '../middlewares/validateRequest.js';
import { findHospitals } from '../services/nav/hospitals.js';
import { trafficTile } from '../services/nav/tomtom.js';
import { incidents } from '../services/nav/tomtomClient.js';
import * as trips from '../services/nav/tripService.js';
import * as schemas from '../validators/navigation.js';

export function navigationRoutes(limits, access) {
  const router = Router();
  router.use(rateLimiter({ scope: 'nav-address', ...limits.navAddress }));
  router.use(express.json({ limit: '10kb' }), apiKey(access));
  router.use(rateLimiter({ scope: 'nav-client', ...limits.navClient, keyOf: (req) => req.navClient.id }));

  const handle = (method, path, schema, work, status = 200) =>
    router[method](path, validateRequest(schema), async (req, res) => {
      res.status(status).json({ data: await work(req.navClient.id, req.validated, req.navClient) });
    });

  handle('get', '/hospitals', schemas.hospitals, (_client, { query }) => findHospitals(query));
  handle('post', '/route', schemas.route, (_client, { body }) => trips.planRoute(body));
  handle('post', '/trips', schemas.route, (client, { body }) => trips.startTrip(client, body), 201);
  handle('get', '/trips/:id', schemas.byId, (client, { params }) => trips.getTrip(client, params.id));
  handle('post', '/trips/:id/positions', schemas.position, (_id, { params, body }, client) =>
    trips.addPosition(client, params.id, body),
  );
  handle('post', '/trips/:id/reroute', schemas.reroute, (client, { params, body }) =>
    trips.reroute(client, params.id, body),
  );
  handle('post', '/trips/:id/accept', schemas.accept, (client, { params, body }) =>
    trips.acceptOffer(client, params.id, body.offerId),
  );
  handle('post', '/trips/:id/end', schemas.byId, (_id, { params }, client) => trips.endTrip(client, params.id));
  handle('post', '/reports', schemas.report, (client, { body }) => trips.addReport(client, body), 201);
  handle('get', '/traffic', schemas.reportArea, (_client, { query }) => trips.listTraffic(query));
  handle('get', '/incidents', schemas.reportArea, (_client, { query }) => incidents(query));
  router.get('/traffic-tiles/:z/:x/:y', validateRequest(schemas.tile), async (req, res) => {
    const image = await trafficTile(req.validated.params);
    res.set('Cache-Control', 'private, max-age=60').type('png').send(image);
  });
  handle('get', '/reports', schemas.reportArea, (_client, { query }) => trips.listReports(query));
  handle('delete', '/reports/:id', schemas.byId, (client, { params }) => trips.removeReport(client, params.id));
  return router;
}
