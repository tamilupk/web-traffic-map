/**
 * API request handlers
 * Contains the logic for each API endpoint
 * @module api/handlers
 */

const {
  getTrafficRevision,
  queryLogs,
  getRequestGroups,
  getRequestPaths,
  getStats,
  getLocationData,
  getDomains,
  getCountries,
  getThreatTimeline
} = require('../db/queries');
const { networkOwner } = require('../geo/network');
const { getWatcherStatus } = require('../ingestion/watcher');
const { getQueueStatus, processUngelocatedIps } = require('../geo/lookup');
const { getThreatStatus, setAnalyzerEnabled, rescanThreats } = require('../ingestion/threat-worker');
const { getLlmStatus, testLlm } = require('../geo/llm');

/**
 * Handle GET /api/threats
 * Returns timeline of identified threats
 */
function handleGetThreats(c) {
  try {
    const timeline = getThreatTimeline(100);
    return c.json({
      success: true,
      analyzer: getThreatStatus(),
      llm: getLlmStatus(),
      data: timeline
    });
  } catch (error) {
    console.error('Error getting threats:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

async function handleSetAnalyzer(c) {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.enabled !== 'boolean') {
    return c.json({ success: false, error: 'Choose whether to enable analysis.' }, 400);
  }
  setAnalyzerEnabled(body.enabled);
  return c.json({ success: true, analyzer: getThreatStatus() });
}

async function handleTestLlm(c) {
  const success = await testLlm();
  return c.json({ success, llm: getLlmStatus() });
}

function handleRescanThreats(c) {
  if (!rescanThreats()) {
    return c.json({ success: false, error: 'Enable analysis and wait for any active scan to finish before rescanning.' }, 409);
  }
  return c.json({ success: true });
}

function trafficFilters(c) {
  return {
    host: c.req.query('host'),
    device_type: c.req.query('device_type'),
    start_date: c.req.query('start_date'),
    end_date: c.req.query('end_date'),
    ip: c.req.query('ip'),
    country: c.req.query('country'),
    region: c.req.query('region'),
    city: c.req.query('city'),
    home_only: c.req.query('home_only') === 'true'
  };
}

function logFilters(c) {
  const mapped = c.req.query('mapped');
  return {
    ...trafficFilters(c),
    exact_ip: c.req.query('exact_ip'),
    mapped: mapped === 'true' ? true : mapped === 'false' ? false : undefined,
    country_missing: c.req.query('country_missing') === 'true',
    region_missing: c.req.query('region_missing') === 'true',
    city_missing: c.req.query('city_missing') === 'true'
  };
}

function handleRequestDetails(c) {
  const group = c.req.param('group');
  const id = group ?? c.req.query('through');
  const offset = Number(c.req.query('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 ||
      (id !== undefined && (!Number.isSafeInteger(Number(id)) || Number(id) < 0))) {
    return c.json({ success: false, error: 'Invalid page or group.' }, 400);
  }
  const filters = logFilters(c);
  const page = group === undefined
    ? getRequestGroups(filters, id === undefined ? undefined : Number(id), offset)
    : getRequestPaths(filters, Number(group), offset);
  if (group === undefined) {
    for (const row of page.data) {
      if (!row.isp) row.network = networkOwner(row.client_ip);
    }
  }
  return c.json({ success: true, ...page });
}

function handleGetLogs(c) {
  const filters = {
    ...logFilters(c),
    limit: parseInt(c.req.query('limit'), 10) || 1000,
    offset: parseInt(c.req.query('offset'), 10) || 0
  };

  try {
    const logs = queryLogs(filters);
    return c.json({
      success: true,
      revision: getTrafficRevision(),
      count: logs.length,
      data: logs
    });
  } catch (error) {
    console.error('Error querying logs:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle GET /api/stats
 * Returns aggregated statistics
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
function handleGetStats(c) {
  const filters = trafficFilters(c);

  try {
    const stats = getStats(filters);
    return c.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error getting stats:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle GET /api/locations
 * Returns aggregated location data for map display
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
function handleGetLocations(c) {
  const level = c.req.query('level') || 'country';
  const filters = trafficFilters(c);

  try {
    const locations = getLocationData(filters, level);
    return c.json({
      success: true,
      level,
      count: locations.length,
      data: locations
    });
  } catch (error) {
    console.error('Error getting locations:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle GET /api/domains
 * Returns list of unique domains
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
function handleGetDomains(c) {
  try {
    const domains = getDomains();
    return c.json({
      success: true,
      data: domains.map(d => d.host)
    });
  } catch (error) {
    console.error('Error getting domains:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle GET /api/countries
 * Returns list of unique countries
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
function handleGetCountries(c) {
  try {
    const countries = getCountries();
    return c.json({
      success: true,
      data: countries
    });
  } catch (error) {
    console.error('Error getting countries:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle GET /api/status
 * Returns system status (watcher, geo queue)
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
function handleGetStatus(c) {
  try {
    const watcher = getWatcherStatus();
    const geoQueue = getQueueStatus();

    return c.json({
      success: true,
      data: {
        watcher,
        geoQueue
      }
    });
  } catch (error) {
    console.error('Error getting status:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

/**
 * Handle POST /api/geo/process
 * Triggers geo processing for ungelocated IPs
 * @param {Context} c - Hono context
 * @returns {Response} JSON response
 */
async function handleProcessGeo(c) {
  try {
    const count = await processUngelocatedIps(50);
    return c.json({
      success: true,
      processed: count
    });
  } catch (error) {
    console.error('Error processing geo:', error);
    return c.json({ success: false, error: error.message }, 500);
  }
}

module.exports = {
  handleGetLogs,
  handleRequestDetails,
  handleGetStats,
  handleGetLocations,
  handleGetDomains,
  handleGetCountries,
  handleGetStatus,
  handleProcessGeo,
  handleGetThreats,
  handleSetAnalyzer,
  handleTestLlm,
  handleRescanThreats
};
