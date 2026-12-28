# Web Traffic Map

A self-hosted visitor map for Nginx Proxy Manager access logs. Filter requests by
domain, date, country or device. Zoom from country totals to individual IPs,
inspect unmapped requests and review suspicious traffic. Sign in with a passkey.

![Dashboard with simulated traffic](docs/dashboard.png)

## Start with Docker Compose

Use a Linux **amd64** Docker host. No API keys are required.
For **TrueNAS SCALE**, use the [custom app guide](TRUENAS-SETUP.md) and [YAML template](truenas.yaml).

```sh
git clone https://github.com/tamilupk/web-traffic-map.git
cd web-traffic-map
cp .env.example .env
```

Set `NGINX_LOG_PATH` in `.env` to your proxy's log directory. The app reads
`proxy-host-*_access.log` files [in this format](CLAUDE.md#expected-nginx-proxy-log-format).
For remote access, set `WEBAUTHN_ORIGIN=https://traffic.example.com` to your
actual HTTPS origin **before** creating a passkey. Local testing uses
`http://localhost:30045`. Replace the example email below with yours.

```sh
docker compose up -d
docker compose exec web-traffic-map node scripts/invite.js admin@example.com
```

Open the printed link within 24 hours and register a passkey. Keep the link
private. Grant admin access using the same email address.

```sh
docker compose exec web-traffic-map node scripts/promote-admin.js admin@example.com
```

Sign out from the account menu and sign back in. Use **Access** to invite others.
If the map is empty, check the date range, log mount and unmapped count.

**View requests** counts the entire selection. Page through groups of matching
domain, status, method, device and IP, then expand a row to browse its paths.
One IP can appear in multiple groups.

## Configuration and updates

- [All settings](.env.example) are optional except the log path for your installation.
  Back up `TRAFFIC_DATA_PATH` (default `./data`). It holds the database, passkeys,
  signing secret and log offsets. Keep it separate from the read-only log mount.
- By default ipwhois.app receives public visitor IPs. Set `GEO_LOCAL_ONLY=true` for
  local lookups. Missing ISP names use separately labeled network operators. The [Docker image](https://hub.docker.com/r/tamilupk/web-traffic-map)
  includes the unmodified December 2026 [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite)
  and [ASN Lite](https://db-ip.com/db/download/ip-to-asn-lite) databases ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). IP locations are approximate.
- The overview uses bundled [Natural Earth](https://www.naturalearthdata.com/) data.
  Closer views request [OpenStreetMap tiles](https://operations.osmfoundation.org/policies/tiles/)
  or CARTO tiles if you set a browser-visible, domain-restricted `CARTO_BASEMAP_API_KEY`.
- New installs start with analysis paused. An admin can select **Threats → Enable analysis**
  to check existing and incoming logs. Pausing keeps the map and past incidents available.
  The setting persists across restarts. Upgrades retain the previous active behavior.
- Analysis uses local rules unless you set both `OPEN_AI_API_KEY` and `OPEN_AI_API_MODEL`.
  Enabling LLM analysis sends request metadata, including IPs and paths, to the provider.
  Use **Test connection** to check the model with a sample prompt while paused.
  Provider failures show a warning under **Threats** and fall back to local rules.
  Keep real logs, databases, invitation links and `.env` private.

Update with `docker compose pull && docker compose up -d`. Check `/health` after startup.

## Development

Use Node 24. Run `npm ci`, `npm test` and `npm audit`. Start with
`node --env-file=.env src/index.js`. Native Node uses `LOG_DIR`, `DB_PATH` and
`PORT` (default 3000). Set `GEO_CITY_DB` to an uncompressed city MMDB for offline
lookups and the fallback integration test.

[ISC license](LICENSE)
