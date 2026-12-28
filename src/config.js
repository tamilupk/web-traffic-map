/**
 * Configuration module for Web Traffic Map
 * Loads settings from environment variables with sensible defaults
 * @module config
 */

const path = require('path');
const { BlockList, isIP } = require('node:net');

const port = parseInt(process.env.PORT, 10) || 3000;
const origin = new URL(process.env.WEBAUTHN_ORIGIN || `http://localhost:${port}`);

/**
 * Application configuration object
 * @type {Object}
 */
const config = {
  /** Server port */
  port,

  /** Browser-visible CARTO basemap key; restrict it to the website in CARTO */
  cartoBasemapApiKey: process.env.CARTO_BASEMAP_API_KEY || '',

  /** SQLite database path */
  dbPath: process.env.DB_PATH || path.join(process.cwd(), 'data', 'traffic.db'),

  /** Directory containing nginx log files */
  logDir: process.env.LOG_DIR || path.join(process.cwd(), 'nginx-logs'),

  /** Log file pattern to watch */
  logPattern: 'proxy-host-*_access.log',

  /** Geolocation API endpoint */
  geoApiUrl: 'https://ipwhois.app/json',
  geoCityDb: process.env.GEO_CITY_DB,
  geoLocalOnly: process.env.GEO_LOCAL_ONLY === 'true',

  /** Rate limit delay between geo API calls (ms) */
  geoRateLimit: 100,

  /** WebAuthn Relying Party ID (domain, no port, no protocol) */
  rpId: process.env.RP_ID || origin.hostname,

  /** WebAuthn Relying Party Name */
  rpName: process.env.RP_NAME || 'Web Traffic Map',

  /** WebAuthn expected origin (full origin with protocol and port) */
  webauthnOrigin: origin.origin,

  /** JWT secret (if not set, auto-generated and stored in DB) */
  jwtSecret: process.env.JWT_SECRET || null,

  /** JWT expiration time */
  jwtExpiry: process.env.JWT_EXPIRY || '7d'
};

// BlockList also checks IPv4-mapped IPv6 addresses against the IPv4 ranges.
const local = new BlockList();
for (const subnet of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/3',
  '::/128', '::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8'
]) {
  const [address, prefix] = subnet.split('/');
  local.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

function isPrivateIp(ip) {
  const version = isIP(ip);
  return !version || ip.includes('%') || local.check(ip, version === 6 ? 'ipv6' : 'ipv4');
}

module.exports = { config, isPrivateIp };
