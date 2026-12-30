<p align="center">
  <img src="frontend/public/favicon.svg" width="72" alt="MediRoute logo" />
</p>

<h1 align="center">MediRoute</h1>

<p align="center">The fastest road to the hospital for an ambulance, re-checked while you drive.</p>

MediRoute is dynamic routing for ambulances. It uses real traffic (TomTom, and the ambulances on the service), goes around reported blocks and offers a better way when there is one. Companies use it
through an API. The included driver website, which needs no key, is a working example of what they can build with it.

> [!IMPORTANT]
> A prototype. It does not know whether a hospital can take a patient or treat a condition: call ahead. It must
> never delay emergency stabilization.

## What the driver gets

- A full-screen map; the hospital list opens only while you are choosing.
- Turn-by-turn route from the device's GPS, with distance left and arrival time.
- A marker that moves smoothly on the road, on a map that turns to the direction of travel. Touch the map to look
  around; the recentre button follows again.
- The route is coloured by traffic: blue where it flows, yellow where it is slow, red where it is jammed.
- A **Reroute** button that recalculates the best route from where you are.
- TomTom incident alerts as orange dots (tap one to read it). Routes go round closures, floods and accidents.
- A new route after a wrong turn, an offer when a faster or unblocked way appears, and the old route shown
  briefly after a change.
- **Change** to pick another hospital during a trip.
- One-tap reports for a blocked road, an accident or flooding.
- On a device without precise location (most laptops), a **test drive** that moves along the route. It is labelled
  simulated and never counts as traffic.

Directions are shown on screen only; there is no voice.

## How rerouting works

The app sends its position while a trip is active, and the server decides:

| Situation | What happens |
| --- | --- |
| Two positions in a row more than 50 m (plus GPS accuracy) off the route | The route is replaced |
| Every 30 seconds, a way saves at least 60 seconds and 10% of the time left | It is offered; the driver accepts or keeps the current one |
| A block is reported on the road ahead | A way around is offered at once |
| GPS accuracy worse than 100 m | The position is ignored |

At each 30-second check the arrival time is updated to the current speeds.

### Traffic

With a TomTom key, the speeds on the roads of a route are looked up before the route is used and at each re-check,
so routes and arrival times follow real traffic. Where enough ambulances have driven a road (two different trips in
10 minutes), their speed is used instead. Elsewhere normal road speeds apply.

### Which roads

Routes follow connected roads from OpenStreetMap and obey one-way and turn rules. Private and destination-only
roads are used only to start or end there, never to cut through, and farm tracks are avoided. This is only as good
as the map: a private lane that nobody has marked as private looks like any other road.

## Using the API

A company sends its key in `X-API-Key` with every request. The API starts a trip, takes positions, offers and accepts
routes, lists hospitals and live traffic, and records road reports.

```powershell
curl.exe -H "X-API-Key: <key>" "http://localhost:8080/v1/nav/hospitals?latitude=22.3072&longitude=73.1812&limit=3"
```

All endpoints, fields and error codes are in [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md).

## Parts

| Folder or service | What it is |
| --- | --- |
| `frontend` | Driver app: HTML, CSS, JavaScript and Leaflet, served by nginx |
| `backend` | API: Node.js and Express |
| `valhalla` | Road routing with live speeds, self-hosted ([Valhalla](https://github.com/valhalla/valhalla)) |
| PostgreSQL | Company keys (stored hashed), trips and road reports |
| Redis | Live speeds and rate limits |

All of it is free software, with map and hospital data from OpenStreetMap (ODbL). The area covered is Gujarat.

## Getting started

You need Docker Desktop. Node.js 22 or later is needed only for development.

1. Copy `.env.example` to `.env` and fill in `POSTGRES_PASSWORD` and `REDIS_PASSWORD`. To run the backend or the
   tests outside Docker, put the same values inside `DATABASE_URL` and `REDIS_URL`. For TomTom traffic, also set
   `TOMTOM_API_KEY` to a free key from <https://developer.tomtom.com>.
2. Build the map data and hospital list (downloads about 226 MB):

```powershell
./scripts/prepare-routing.ps1
```

3. Start everything. The first start builds the road tiles, which takes several minutes:

```powershell
docker compose --profile app up -d --build
```

4. Open <http://localhost:8080>, press **Start GPS** and pick a hospital.
5. For a company using the API, create a key. It is printed once:

```powershell
docker compose --profile app exec backend node scripts/createApiKey.js "My company"
```

To stop:

```powershell
docker compose --profile app stop
```

## Trying it out

### Simulated traffic

One vehicle cannot make traffic, so a simulator can fake it for a demonstration. Start a trip in the app, then run:

```powershell
docker compose --profile app exec backend node scripts/simulate.js
```

Three made-up vehicles crawl along the road ahead of you. The road turns red and, if there is a way around that
saves enough time, the app offers it. The app labels this traffic **SIMULATED**, and it disappears when the
simulator stops (after 10 minutes, or Ctrl+C).

Options: `--minutes`, `--kph`, `--ahead` and `--length` (metres), or `--from lat,lng --to lat,lng` to jam a chosen
road. Everyone on the server sees it, so never run it where real drivers are routing.

### On a phone

Phones allow GPS only over https. A tunnel gives an https address for port 8080:

```powershell
ngrok http 8080
```

Anyone with that address can use the app and the API without a key, so close the tunnel afterwards. Keep the app
in front with the screen on.

## Development

```powershell
docker compose --profile app up -d postgres redis
```

In `backend` and in `frontend`: `npm install`, `npm test`, `npm run lint`. In `frontend`, `npm run dev` serves the
app on port 5173 and expects the API on port 4000.

With the whole stack running, this checks routing, live speeds and rerouting with made-up positions (about two
minutes):

```powershell
node tests/e2e/nav.mjs http://localhost:8080 <key>
```

If the web server answers 502 after the backend container was recreated:

```powershell
docker compose --profile app restart frontend
```

## Limitations

- False positions or reports from one company affect everyone.
- The hospital list is whatever OpenStreetMap calls a hospital, including eye, children's and ENT hospitals.
- The website needs no key, so anyone who can reach it can plan routes and report blocks. Set
  `DRIVER_APP_OPEN=false` to require a company key everywhere (the website then stops working).
- TomTom's free allowance is limited: routes ask for up to `TOMTOM_MONTHLY_SEGMENT_LIMIT` (19,000) road speeds
  and the map for `TOMTOM_MONTHLY_TILE_LIMIT` (190,000) tiles a month, then both stop. A long trip with re-checks
  uses a few hundred road speeds an hour. Check TomTom's terms before commercial use.
- Traffic is looked up along the next 12 km of a route and the route being offered, not every possible road.
- The public OpenStreetMap tile servers are not meant for a commercial product: host tiles before real use.
- Testing with real GPS on a moving phone is still to be done.

See [docs/DECISIONS.md](docs/DECISIONS.md) and [docs/SECURITY.md](docs/SECURITY.md).
