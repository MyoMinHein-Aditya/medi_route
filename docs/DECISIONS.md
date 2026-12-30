# Decisions

On 2026-12-29 the product became drivers only: routing and rerouting to a hospital, offered as an API with the
driver app as an example. It replaces the PRD in `docs/`. The earlier paramedic, hospital-acceptance and
superadmin system is in git history (up to commit f64a32a).

| Topic | Decision |
|---|---|
| Router | Valhalla: vehicle size per request and live speeds. See `.10x/adrs/001-valhalla-for-dynamic-rerouting.md`. |
| Vehicles | Ambulances only (2026-12-30). No vehicle type or size. |
| Roads | Private and destination-only roads get the largest penalty: a trip may start or end on one, never cut through. |
| TomTom | Since 2026-12-30: map tiles, and road speeds along each route written into the router (free allowance). |
| Traffic | Our own speeds win over TomTom's. A live speed needs two different trips, is their median, expires after 10 minutes and is never 0 (closed). |
| Speed samples | Not counted near a trip's start and destination: waiting there is not congestion. |
| Simulated traffic | Made by `backend/scripts/simulate.js` under a key marked simulated; counted separately, shown as SIMULATED and removed when its trips end. |
| Road blocks | Reported by drivers, shared by all companies, expire, passed to the router per request. |
| Rerouting | A better route is offered and the driver accepts it. Only a driver who has left the route gets a new one directly. |
| Sign-in | One access key per company. The website needs none (2026-12-30). No user accounts. |
| Hospital list | OpenStreetMap `amenity=hospital`, built with the map data. It says nothing about what a hospital treats or whether it can take a patient. |
| Storage | PostgreSQL: companies, trips, reports. Redis: live speeds, rate limits. |
| File access | The backend container joins group 0 to write `traffic.tar`, which Valhalla creates as root. |
| Old database | The old tables stay in an existing database, unused. New installs create only the routing tables. |
