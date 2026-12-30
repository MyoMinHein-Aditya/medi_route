# Security

## Controls
- Companies use an API key: 24 random bytes, stored only as a SHA-256 hash.
- The TomTom key stays on the server; browsers get traffic pictures through the backend, and it is never logged.
- A company reads and changes only its own trips and reports. Reports themselves are visible to all.
- Strict request schemas, parameterized SQL, rate limits per key and per address, no secrets in source.
- nginx overwrites `X-Forwarded-For`; the backend trusts only the nginx address. The app builds its page without `innerHTML`.

## Open before real use
- **False data:** one company's positions or reports change everyone's routes. There are no plausibility checks.
- **No sign-in on the website** (`DRIVER_APP_OPEN=true`, the Docker default): anyone who reaches it can use the API,
  report blocks for everyone, send positions that change traffic and use up the TomTom allowance.
- **Company keys:** there is no rotation or revocation command (set `nav_clients.active` to false).
- **TomTom:** points along each route are sent to TomTom to get road speeds, which shows roughly where an
  ambulance is going.
- **Location data:** trips keep their start, destination, route and last position without a retention limit.
- **Outside services:** browsers load map tiles from OpenStreetMap, which shows roughly where a driver is, and
  fonts from Google. Routing itself and the hospital list stay local.
- TLS, encryption at rest, backups, secret manager, penetration test.
