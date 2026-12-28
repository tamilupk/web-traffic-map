# TrueNAS SCALE custom app

Use a Docker-based SCALE release with [Install via YAML](https://www.truenas.com/docs/scale/25.10/scaleuireference/apps/installcustomappscreens/) on an amd64 system.
The [Compose template](truenas.yaml) uses the published image and needs no API keys.

## Install

1. Create a dataset for the app database. Give the container write access to it
   and read access to the Nginx Proxy Manager log directory. Use separate paths.
2. Route a hostname with trusted HTTPS to port **30045** on the NAS. Use this
   hostname for passkeys. A plain HTTP LAN address cannot register passkeys.
3. Open **Apps → Discover Apps → ⋮ → Install via YAML**. Name the app
   `web-traffic-map` and paste [truenas.yaml](truenas.yaml).
4. Replace the two `source` paths and `WEBAUTHN_ORIGIN`. Include a nonstandard
   external port if applicable. The app derives the passkey domain from this URL.
   To change the NAS port, edit only the left side of `30045:30045`.
5. Save, wait for the app to start and open `/health` on your hostname.
   Look for `"status":"ok"`.

## First administrator

Open the running app's container shell and use your own email throughout.

```sh
node scripts/invite.js admin@example.com
```

Open the printed link in your browser and register a passkey. The link expires
in 24 hours. Run the next command in the container shell.

```sh
node scripts/promote-admin.js admin@example.com
```

Sign out and back in to see **Access**. Use it to generate more invite links.

New installations start with threat analysis paused. In **Threats**, select
**Enable analysis** to start. To use an LLM, set the provider variables in the
app environment, redeploy and use **Test connection** before enabling analysis.

## Updates and troubleshooting

- For an existing installation, pull the new image and recreate the app with
  the same `/data`, `/logs`, passkey origin, RP ID and secret settings. Back up
  `/data` first. No reimport or new invitation is needed.
- The template uses local geolocation. Budget about 120 MiB for the city database
  in addition to the application. Set `GEO_LOCAL_ONLY` to `"false"` for ipwhois.app
  lookups with a local fallback. See [privacy and settings](README.md#configuration-and-updates).
- For an empty map, check `ls -l /logs` in the container for readable
  `proxy-host-*_access.log` files, confirm the selected dates and inspect
  **unmapped**. Private addresses stay unplaced. Incomplete public IP lookups
  retry on startup and every five minutes.
