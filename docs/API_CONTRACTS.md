# API (`/v1/nav`)

For companies. Every request carries `X-API-Key` (with `DRIVER_APP_OPEN=true` a request without one is treated as
the website); create one with `node scripts/createApiKey.js "Name"`
(in Docker: `docker compose --profile app exec backend node scripts/createApiKey.js "Name"`). Limit:
6000 requests per minute per key. A company sees only its own trips; road reports are shared by all.

The service routes ambulances only; requests carry no vehicle.

| Method and path | Body | Returns |
|---|---|---|
| `GET /hospitals?latitude&longitude&q&limit` | | hospitals, nearest first: `name`, `address`, `latitude`, `longitude`, `distanceKm` (straight line) |
| `POST /route` | `origin`, `destination` | one route |
| `POST /trips` | same | `201`: `tripId`, `route`, `offer`, `traffic` |
| `GET /trips/:id` | | the trip |
| `POST /trips/:id/positions` | `latitude`, `longitude`, `accuracy?` (m), `speedKph?`, `simulated?` (a test drive: never learned as traffic) | the trip plus `offRoute`, `changed`, `routingUnavailable` |
| `POST /trips/:id/accept` | `offerId` | the trip with the offered route |
| `POST /trips/:id/end` | | `status: "ended"` |
| `GET /traffic?south&north&west&east` | | roads with a live speed: `path`, `kph`, `level` (`free`, `slow`, `heavy`), `simulated` |
| `GET /traffic-tiles/:z/:x/:y` | | 512 px PNG of TomTom traffic for the website's map; `503` without a key or over the monthly cap |
| `POST /reports` | `latitude`, `longitude`, `type` (`road_blocked`, `accident`, `flooded`), `minutes?` (default 60) | `201`: report |
| `GET /reports?south&north&west&east` | | active reports |
| `DELETE /reports/:id` | | withdraws your own report |

Route: `distanceKm`, `durationSeconds`, `geometry` (`[latitude, longitude]`), `steps` (`turn`, `instruction`, `street`, `atKm`), `blocksIgnored`
(true when no road avoids the reported blocks).

Rerouting, decided on each position:
- Two fixes more than 50 m (plus accuracy) off the route: the route is replaced (`changed: true`).
- Every 30 s, or at once when a block is reported ahead: an `offer` with `reason` `faster` (saves at least
  60 s and 10%) or `blocked_ahead`. It applies only after `accept`.
- Fixes with accuracy worse than 150 m are ignored.
- At each re-check `route.durationSeconds` is updated to the whole route at the current speeds, so the arrival
  time follows the traffic.

Traffic: with a TomTom key, speeds are looked up along a route before it is returned or offered
(`traffic.tomtomRoadSegments`). A road that `TRAFFIC_MIN_VEHICLES` (2) different trips reported in the last 10
minutes uses their speed instead (`liveRoadSegments`). Elsewhere normal road speeds apply.
`traffic.simulatedRoadSegments` counts roads whose speed includes made-up data from the simulator; show it as such.
`GET /traffic` returns only the ambulances' own speeds.

Success is `{ "data": ... }`. Errors are `{ "success": false, "error": { "code", "message", "details" }, "requestId" }`:
`VALIDATION_ERROR` (400), `UNAUTHENTICATED` (401), `NOT_FOUND` (404), `CONFLICT` (409), `NO_ROUTE` (422),
`RATE_LIMITED` (429), `HOSPITALS_UNAVAILABLE`, `ROUTING_UNAVAILABLE` (503).

`GET /health/live` and `GET /health/ready` (no key) report PostgreSQL, Redis and the routing server.

### Traffic on the route, and rerouting on demand

Every `route` carries `congestion`: `[{ level: "slow" | "heavy", path: [[lat, lng], …] }]`, the stretches of the
route that are slow now. The rest is free or has no traffic data.

`POST /v1/nav/trips/:id/reroute` with `{ latitude, longitude }` recalculates the best route from there, replaces the
trip's route, drops any pending offer and returns the trip.

### Incidents

`GET /v1/nav/incidents?south&north&west&east` returns TomTom's present incidents:
`[{ id, latitude, longitude, type, description, delaySeconds, from, to }]`, or `[]` without a key. Routes avoid
`road_closed`, `flooded` and `accident`; jams and lane closures count through road speeds only.
