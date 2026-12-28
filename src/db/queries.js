/**
 * Database query functions for log storage and retrieval
 * @module db/queries
 */

const { getDatabase } = require('./schema');
const { isPrivateIp } = require('../config');

// Used by live polling to notice completed lookups even without a new home-page hit.
let trafficRevision = Date.now();

const mapped = `(g.latitude BETWEEN -90 AND 90 AND g.longitude BETWEEN -180 AND 180
  AND g.country_code IS NOT 'XX')`;

/**
 * Insert a log entry into the database
 * @param {Object} entry - Parsed log entry
 * @returns {Database.RunResult} Insert result
 */
function insertLog(entry) {
  const db = getDatabase();
  const stmt = db.prepare(`
    INSERT INTO logs (
      timestamp, timestamp_unix, status, upstream_status, method,
      protocol, host, path, client_ip, response_length,
      gzip_ratio, backend, user_agent, referer, device_type
    ) VALUES (
      @timestamp, @timestamp_unix, @status, @upstream_status, @method,
      @protocol, @host, @path, @client_ip, @response_length,
      @gzip_ratio, @backend, @user_agent, @referer, @device_type
    )
  `);
  const result = stmt.run(entry);
  trafficRevision++;
  return result;
}

/**
 * Insert multiple log entries in a transaction
 * @param {Array<Object>} entries - Array of parsed log entries
 * @returns {number} Number of entries inserted
 */
function insertLogs(entries) {
  const db = getDatabase();
  const stmt = db.prepare(`
    INSERT INTO logs (
      timestamp, timestamp_unix, status, upstream_status, method,
      protocol, host, path, client_ip, response_length,
      gzip_ratio, backend, user_agent, referer, device_type
    ) VALUES (
      @timestamp, @timestamp_unix, @status, @upstream_status, @method,
      @protocol, @host, @path, @client_ip, @response_length,
      @gzip_ratio, @backend, @user_agent, @referer, @device_type
    )
  `);

  const insertMany = db.transaction((entries) => {
    for (const entry of entries) {
      stmt.run(entry);
    }
    return entries.length;
  });

  const count = insertMany(entries);
  if (count) trafficRevision++;
  return count;
}

function trafficFilters(filters) {
  const conditions = [];
  const params = {};

  if (filters.host) {
    conditions.push('l.host = @host');
    params.host = filters.host;
  }

  if (filters.device_type) {
    conditions.push('l.device_type = @device_type');
    params.device_type = filters.device_type;
  }

  if (filters.start_date) {
    conditions.push('l.timestamp_unix >= @start_unix');
    const startDate = filters.start_date.includes('T') ? filters.start_date : filters.start_date + 'T00:00:00';
    params.start_unix = Math.floor(new Date(startDate).getTime() / 1000);
  }

  if (filters.end_date) {
    conditions.push('l.timestamp_unix <= @end_unix');
    const endDate = filters.end_date.includes('T') ? filters.end_date : filters.end_date + 'T23:59:59';
    params.end_unix = Math.floor(new Date(endDate).getTime() / 1000);
  }

  if (filters.mapped === true) conditions.push(mapped);
  if (filters.mapped === false) conditions.push(`NOT COALESCE(${mapped}, 0)`);

  if (filters.exact_ip) {
    conditions.push('l.client_ip = @exact_ip');
    params.exact_ip = filters.exact_ip;
  } else if (filters.ip) {
    conditions.push('l.client_ip LIKE @ip');
    params.ip = `%${filters.ip}%`;
  }

  for (const [key, column] of [['country', 'country_code'], ['region', 'region'], ['city', 'city']]) {
    if (filters[key]) {
      conditions.push(`g.${column} = @${key}`);
      params[key] = filters[key];
    } else if (filters[key + '_missing']) {
      conditions.push(`g.${column} IS NULL`);
    }
  }

  if (filters.through !== undefined) {
    conditions.push('l.id <= @through');
    params.through = filters.through;
  }

  if (filters.home_only) {
    conditions.push("(l.path = '/' OR l.path LIKE '/?%')");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereClause, params };
}

/**
 * Query logs with filters
 * @param {Object} filters - Query filters
 * @param {string} [filters.host] - Filter by host/domain
 * @param {string} [filters.device_type] - Filter by device type
 * @param {string} [filters.start_date] - Start date (ISO string)
 * @param {string} [filters.end_date] - End date (ISO string)
 * @param {string} [filters.ip] - Filter by IP address
 * @param {string} [filters.country] - Filter by country code
 * @param {boolean} [filters.home_only] - Only show "/" requests
 * @param {number} [filters.limit] - Max results (default 1000)
 * @param {number} [filters.offset] - Offset for pagination
 * @returns {Array<Object>} Matching log entries with geo data
 */
function queryLogs(filters = {}) {
  const db = getDatabase();
  const { whereClause, params } = trafficFilters(filters);
  const limit = filters.limit || 1000;
  const offset = filters.offset || 0;

  const sql = `
    SELECT
      l.*,
      g.country,
      g.country_code,
      g.region,
      g.city,
      g.latitude,
      g.longitude,
      g.isp,
      g.country_flag
    FROM logs l
    LEFT JOIN geo_cache g ON l.client_ip = g.ip
    ${whereClause}
    ORDER BY l.timestamp_unix DESC
    LIMIT @limit OFFSET @offset
  `;

  params.limit = limit;
  params.offset = offset;

  return db.prepare(sql).all(params);
}

// Count the whole selection before paging. Keep newly ingested rows out of
// subsequent pages and use the newest ID in a group as its stable handle.
function getRequestGroups(filters, through, offset = 0) {
  const db = getDatabase();
  const limit = 50;
  through ??= db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM logs').get().id;
  const { whereClause, params } = trafficFilters({ ...filters, through });
  const rows = db.prepare(`
    WITH grouped AS MATERIALIZED (
      SELECT MAX(l.id) AS group_id, l.host, l.status, l.method, l.device_type,
             l.client_ip, g.isp, COUNT(*) AS count
      FROM logs l LEFT JOIN geo_cache g ON l.client_ip = g.ip
      ${whereClause}
      GROUP BY l.host, l.status, l.method, l.device_type, l.client_ip
    )
    SELECT * FROM (
      SELECT COUNT(*) AS groups, COALESCE(SUM(count), 0) AS total,
             COUNT(DISTINCT client_ip) AS unique_ips FROM grouped
    ) LEFT JOIN (
      SELECT * FROM grouped ORDER BY count DESC, group_id DESC LIMIT @limit OFFSET @offset
    ) ON 1
    ORDER BY count DESC, group_id DESC
  `).all({ ...params, limit, offset });
  const { groups, total, unique_ips } = rows[0];
  const data = rows[0].group_id == null ? [] : rows.map(({ groups, total, unique_ips, ...row }) => row);
  return { total, unique_ips, groups, through, limit, offset, data };
}

// Fetch paths only for an expanded group. IS also matches nullable log fields.
function getRequestPaths(filters, groupId, offset = 0) {
  const { whereClause, params } = trafficFilters({ ...filters, through: groupId });
  const limit = 50;
  const data = getDatabase().prepare(`
    SELECT l.timestamp, l.path
    FROM logs ref JOIN logs l ON l.client_ip = ref.client_ip
      AND l.host IS ref.host AND l.status IS ref.status
      AND l.method IS ref.method AND l.device_type IS ref.device_type
    LEFT JOIN geo_cache g ON l.client_ip = g.ip
    ${whereClause} AND ref.id = @through
    ORDER BY l.timestamp_unix DESC, l.id DESC
    LIMIT @limit OFFSET @offset
  `).all({ ...params, limit, offset });
  return { limit, offset, data };
}

/**
 * Get aggregated statistics
 * @param {Object} filters - Same filters as queryLogs
 * @returns {Object} Statistics object
 */
function getStats(filters = {}) {
  const db = getDatabase();
  const { whereClause, params } = trafficFilters(filters);
  const from = `FROM logs l LEFT JOIN geo_cache g ON l.client_ip = g.ip ${whereClause}`;
  const totals = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(DISTINCT l.client_ip) AS unique_ips,
      COUNT(*) FILTER (WHERE ${mapped}) AS mapped_requests,
      COUNT(DISTINCT l.client_ip) FILTER (WHERE ${mapped}) AS mapped_ips
    ${from}
  `).get(params);

  // By device type
  const deviceSql = `
    SELECT device_type, COUNT(*) as count
    ${from}
    GROUP BY device_type
  `;
  const byDevice = db.prepare(deviceSql).all(params);

  // By host
  const hostSql = `
    SELECT host, COUNT(*) as count
    ${from}
    GROUP BY host
    ORDER BY count DESC
  `;
  const byHost = db.prepare(hostSql).all(params);

  // By country
  const countrySql = `
    SELECT g.country, g.country_code, g.country_flag, COUNT(*) as count
    ${from}
    GROUP BY g.country_code
    ORDER BY count DESC
    LIMIT 20
  `;
  const byCountry = db.prepare(countrySql).all(params);

  // Equal time intervals across the selected range, including empty intervals.
  const activity = Array(24).fill(0);
  if (params.end_unix >= params.start_unix) {
    const buckets = db.prepare(`
      SELECT CAST((l.timestamp_unix - @start_unix) * 24 /
        (@end_unix - @start_unix + 1) AS INTEGER) AS bucket, COUNT(*) AS hits
      ${from} GROUP BY bucket
    `).all(params);
    for (const { bucket, hits } of buckets) activity[bucket] = hits;
  }

  return {
    ...totals,
    activity,
    byDevice,
    byHost,
    byCountry
  };
}

/**
 * Get aggregated location data for map display
 * @param {Object} filters - Query filters
 * @param {string} level - Aggregation level: 'country', 'region', 'city', 'ip'
 * @returns {Array<Object>} Location data with counts
 */
function getLocationData(filters = {}, level = 'country') {
  const db = getDatabase();
  // Exclude incomplete rows before aggregation so a bad cache entry cannot
  // hide an entire country or skew a marker's coordinates and request count.
  const { whereClause, params } = trafficFilters({ ...filters, mapped: true });

  let groupBy, selectFields;
  switch (level) {
    case 'region':
      groupBy = 'g.country_code, g.region';
      selectFields = 'g.country, g.country_code, g.region, AVG(g.latitude) as latitude, AVG(g.longitude) as longitude';
      break;
    case 'city':
      groupBy = 'g.country_code, g.region, g.city';
      selectFields = 'g.country, g.country_code, g.region, g.city, AVG(g.latitude) as latitude, AVG(g.longitude) as longitude';
      break;
    case 'ip':
      groupBy = 'l.client_ip';
      selectFields = 'l.client_ip, g.country, g.country_code, g.region, g.city, g.latitude, g.longitude';
      break;
    default: // country
      groupBy = 'g.country_code';
      selectFields = 'g.country, g.country_code, g.country_flag, AVG(g.latitude) as latitude, AVG(g.longitude) as longitude';
  }

  const sql = `
    SELECT
      ${selectFields},
      COUNT(*) as request_count,
      COUNT(DISTINCT l.client_ip) as unique_ips
    FROM logs l
    LEFT JOIN geo_cache g ON l.client_ip = g.ip
    ${whereClause}
    GROUP BY ${groupBy}
    ORDER BY request_count DESC
  `;

  return db.prepare(sql).all(params);
}

/**
 * Get list of unique domains/hosts
 * @returns {Array<string>} List of hosts
 */
function getDomains() {
  const db = getDatabase();
  return db.prepare('SELECT DISTINCT host FROM logs WHERE host IS NOT NULL ORDER BY host').all();
}

/**
 * Get list of unique countries
 * @returns {Array<Object>} List of countries with codes and flags
 */
function getCountries() {
  const db = getDatabase();
  return db.prepare(`
    SELECT DISTINCT country, country_code, country_flag
    FROM geo_cache
    WHERE country IS NOT NULL
    ORDER BY country
  `).all();
}

/**
 * Get file position for incremental ingestion
 * @param {string} filePath - Path to log file
 * @returns {number} Byte offset
 */
function getFilePosition(filePath) {
  const db = getDatabase();
  const result = db.prepare('SELECT byte_offset FROM file_positions WHERE file_path = ?').get(filePath);
  return result ? result.byte_offset : 0;
}

/**
 * Update file position after ingestion
 * @param {string} filePath - Path to log file
 * @param {number} offset - New byte offset
 */
function setFilePosition(filePath, offset) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO file_positions (file_path, byte_offset, last_updated)
    VALUES (@filePath, @offset, CURRENT_TIMESTAMP)
    ON CONFLICT(file_path) DO UPDATE SET
      byte_offset = @offset,
      last_updated = CURRENT_TIMESTAMP
  `).run({ filePath, offset });
}

/**
 * Get cached geo data for an IP
 * @param {string} ip - IP address
 * @returns {Object|null} Geo data or null
 */
function getGeoCache(ip) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM geo_cache WHERE ip = ?').get(ip);
}

/**
 * Cache geo data for an IP
 * @param {string} ip - IP address
 * @param {Object} geoData - Geo data from API
 */
function setGeoCache(ip, geoData) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO geo_cache (
      ip, country, country_code, region, city,
      latitude, longitude, isp, timezone, country_flag
    ) VALUES (
      @ip, @country, @country_code, @region, @city,
      @latitude, @longitude, @isp, @timezone, @country_flag
    )
    ON CONFLICT(ip) DO UPDATE SET
      country = @country,
      country_code = @country_code,
      region = @region,
      city = @city,
      latitude = @latitude,
      longitude = @longitude,
      isp = @isp,
      timezone = @timezone,
      country_flag = @country_flag,
      cached_at = CURRENT_TIMESTAMP
  `).run({
    ip,
    country: geoData.country || null,
    country_code: geoData.country_code || null,
    region: geoData.region || null,
    city: geoData.city || null,
    latitude: geoData.latitude ?? null,
    longitude: geoData.longitude ?? null,
    isp: geoData.isp || null,
    timezone: geoData.timezone || null,
    country_flag: geoData.country_flag || null
  });
  trafficRevision++;
}

/**
 * Get IPs that need geolocation lookup
 * @param {number} limit - Max IPs to return
 * @returns {Array<string>} List of IPs without geo data
 */
function getIpsNeedingGeo(limit = 100, after = '') {
  const rows = getDatabase().prepare(`
    SELECT DISTINCT l.client_ip
    FROM logs l
    LEFT JOIN geo_cache g ON l.client_ip = g.ip
    WHERE l.client_ip > ? AND NOT COALESCE(${mapped}, 0)
    ORDER BY l.client_ip
  `).iterate(after);

  const ips = [];
  for (const { client_ip } of rows) {
    if (!isPrivateIp(client_ip)) ips.push(client_ip);
    if (ips.length >= limit) break;
  }
  return ips;
}

function isThreatEnabled() {
  return getDatabase().prepare("SELECT value FROM app_state WHERE key = 'threat_enabled'").get()?.value === '1';
}

function setThreatEnabled(enabled) {
  getDatabase().prepare("UPDATE app_state SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = 'threat_enabled'")
    .run(enabled ? '1' : '0');
}

/**
 * Get the last scanned timestamp for threat analysis
 * @returns {number} Unix timestamp
 */
function getLastThreatScanTime() {
  const db = getDatabase();
  const result = db.prepare("SELECT value FROM app_state WHERE key = 'last_threat_scan_time'").get();
  if (result) return parseInt(result.value, 10);
  
  // If never scanned, get the timestamp of the oldest log
  const firstLog = db.prepare("SELECT MIN(timestamp_unix) as min_time FROM logs").get();
  return firstLog && firstLog.min_time ? firstLog.min_time : Math.floor(Date.now() / 1000);
}

/**
 * Set the last scanned timestamp
 * @param {number} timestamp - Unix timestamp
 */
function setLastThreatScanTime(timestamp) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO app_state (key, value, updated_at)
    VALUES ('last_threat_scan_time', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = CURRENT_TIMESTAMP
  `).run(timestamp.toString());
}

/**
 * Get logs in a specific time range grouped by IP and Host
 * @param {number} startTime - Unix timestamp
 * @param {number} endTime - Unix timestamp
 * @returns {Array<Object>} Logs grouped by IP and host
 */
function getLogsForAnalysis(startTime, endTime) {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT client_ip, host, path, method, status, user_agent, timestamp
    FROM logs
    WHERE timestamp_unix >= ? AND timestamp_unix < ?
    ORDER BY timestamp_unix ASC
  `).all(startTime, endTime);

  // Group by IP and Host
  const grouped = {};
  rows.forEach(row => {
    const key = `${row.client_ip}_${row.host}`;
    if (!grouped[key]) {
      grouped[key] = {
        ip: row.client_ip,
        host: row.host,
        requests: []
      };
    }
    grouped[key].requests.push({
      path: row.path,
      method: row.method,
      status: row.status,
      ua: row.user_agent,
      time: row.timestamp
    });
  });

  return Object.values(grouped);
}

/**
 * Save a threat incident
 * @param {Object} incident - Incident details
 */
function saveThreatIncident(incident) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO threat_incidents (
      ip, host, incident_date, incident_unix, risk_score, 
      threat_level, summary, explanation, details, request_count
    ) VALUES (
      @ip, @host, @incident_date, @incident_unix, @risk_score, 
      @threat_level, @summary, @explanation, @details, @request_count
    )
  `).run({
    ...incident,
    details: JSON.stringify(incident.findings)
  });
}

/**
 * Get threat timeline
 * @param {number} limit - Max results
 * @returns {Array<Object>} Timeline of incidents
 */
function getThreatTimeline(limit = 100) {
  const db = getDatabase();
  return db.prepare(`
    SELECT t.*, g.country, g.country_flag, g.isp
    FROM threat_incidents t
    LEFT JOIN geo_cache g ON t.ip = g.ip
    ORDER BY t.incident_unix DESC
    LIMIT ?
  `).all(limit);
}

/**
 * Clear all threat incidents and reset scan time
 */
function resetThreatAnalysis() {
  const db = getDatabase();
  db.prepare("DELETE FROM threat_incidents").run();
  db.prepare("DELETE FROM app_state WHERE key = 'last_threat_scan_time'").run();
  // Optional: if the user wants a REALLY full rescan including re-reading files from disk
  // db.prepare("UPDATE file_positions SET byte_offset = 0").run();
}

// ========== Auth Queries ==========

/**
 * Create a user record
 * @param {string} email
 * @param {string} displayName
 * @returns {Object} The created user with id
 */
function createUser(email, displayName) {
  const db = getDatabase();
  const result = db.prepare(
    'INSERT INTO users (email, display_name) VALUES (?, ?)'
  ).run(email, displayName);
  return { id: result.lastInsertRowid, email, display_name: displayName };
}

/**
 * Get user by ID
 * @param {number} id
 * @returns {Object|undefined}
 */
function getUserById(id) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

/**
 * Get user by email
 * @param {string} email
 * @returns {Object|undefined}
 */
function getUserByEmail(email) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

/**
 * Promote a user to admin
 * @param {string} email
 * @returns {boolean} True if user was found and promoted
 */
function promoteToAdmin(email) {
  const db = getDatabase();
  const result = db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(email);
  return result.changes > 0;
}

/**
 * Save a passkey credential for a user
 * @param {Object} credential
 */
function savePasskeyCredential(credential) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO passkey_credentials (user_id, credential_id, public_key, counter, transports)
    VALUES (@user_id, @credential_id, @public_key, @counter, @transports)
  `).run({
    user_id: credential.user_id,
    credential_id: credential.credential_id,
    public_key: credential.public_key,
    counter: credential.counter,
    transports: JSON.stringify(credential.transports || [])
  });
}

/**
 * Get all passkey credentials for a user
 * @param {number} userId
 * @returns {Array<Object>}
 */
function getPasskeyCredentialsByUserId(userId) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM passkey_credentials WHERE user_id = ?').all(userId);
}

/**
 * Get a passkey credential by credential_id
 * @param {string} credentialId - base64url-encoded credential ID
 * @returns {Object|undefined}
 */
function getPasskeyCredentialById(credentialId) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM passkey_credentials WHERE credential_id = ?').get(credentialId);
}

/**
 * Update the counter on a credential after successful authentication
 * @param {string} credentialId
 * @param {number} newCounter
 */
function updateCredentialCounter(credentialId, newCounter) {
  const db = getDatabase();
  db.prepare('UPDATE passkey_credentials SET counter = ? WHERE credential_id = ?').run(newCounter, credentialId);
}

/**
 * Create an invite token
 * @param {string} email
 * @param {string} token - UUID
 * @param {string} expiresAt - ISO date string
 */
function createInviteToken(email, token, expiresAt) {
  const db = getDatabase();
  db.prepare(
    'INSERT INTO invite_tokens (email, token, expires_at) VALUES (?, ?, ?)'
  ).run(email, token, expiresAt);
}

/**
 * Get an invite token record
 * @param {string} token
 * @returns {Object|undefined}
 */
function getInviteToken(token) {
  const db = getDatabase();
  return db.prepare('SELECT * FROM invite_tokens WHERE token = ?').get(token);
}

/**
 * Mark an invite token as used
 * @param {string} token
 */
function markInviteTokenUsed(token) {
  const db = getDatabase();
  db.prepare('UPDATE invite_tokens SET used = 1 WHERE token = ?').run(token);
}

/**
 * Store a WebAuthn challenge
 * @param {string} challenge
 * @param {number|null} userId
 * @param {string} type - 'registration' or 'authentication'
 * @param {string} expiresAt - ISO date string
 */
function storeChallenge(challenge, userId, type, expiresAt) {
  const db = getDatabase();
  db.prepare(
    'INSERT INTO webauthn_challenges (challenge, user_id, type, expires_at) VALUES (?, ?, ?, ?)'
  ).run(challenge, userId, type, expiresAt);
}

/**
 * Get and remove a challenge (one-time use)
 * @param {string} challenge
 * @returns {Object|undefined}
 */
function consumeChallenge(challenge) {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM webauthn_challenges WHERE challenge = ?').get(challenge);
  if (row) {
    db.prepare('DELETE FROM webauthn_challenges WHERE challenge = ?').run(challenge);
  }
  return row;
}

/**
 * Clean up expired challenges
 */
function cleanupExpiredChallenges() {
  const db = getDatabase();
  db.prepare("DELETE FROM webauthn_challenges WHERE datetime(expires_at) <= datetime('now')").run();
}

/**
 * Get or generate JWT secret from app_state
 * @returns {string}
 */
function getOrCreateJwtSecret() {
  const db = getDatabase();
  const row = db.prepare("SELECT value FROM app_state WHERE key = 'jwt_secret'").get();
  if (row) return row.value;

  const crypto = require('crypto');
  const secret = crypto.randomBytes(64).toString('hex');
  db.prepare(
    "INSERT INTO app_state (key, value, updated_at) VALUES ('jwt_secret', ?, datetime('now'))"
  ).run(secret);
  return secret;
}

module.exports = {
  getTrafficRevision: () => trafficRevision,
  insertLog,
  insertLogs,
  queryLogs,
  getRequestGroups,
  getRequestPaths,
  getStats,
  getLocationData,
  getDomains,
  getCountries,
  getFilePosition,
  setFilePosition,
  getGeoCache,
  setGeoCache,
  getIpsNeedingGeo,
  isThreatEnabled,
  setThreatEnabled,
  getLastThreatScanTime,
  setLastThreatScanTime,
  getLogsForAnalysis,
  saveThreatIncident,
  getThreatTimeline,
  resetThreatAnalysis,
  createUser,
  getUserById,
  getUserByEmail,
  promoteToAdmin,
  savePasskeyCredential,
  getPasskeyCredentialsByUserId,
  getPasskeyCredentialById,
  updateCredentialCounter,
  createInviteToken,
  getInviteToken,
  markInviteTokenUsed,
  storeChallenge,
  consumeChallenge,
  cleanupExpiredChallenges,
  getOrCreateJwtSecret
};
