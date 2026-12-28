/** Shared, rate-limited geolocation for ingestion, backfill and admin requests. */
const fs = require('node:fs');
const { setTimeout: delay, setImmediate: yieldToServer } = require('node:timers/promises');
const { Reader } = require('mmdb-lib');
const { config, isPrivateIp } = require('../config');
const { getGeoCache, setGeoCache, getIpsNeedingGeo } = require('../db/queries');

let cityDb;
let retryAfter = 0;
let nextRequest = 0;

function hasCoordinates(data) {
  return Number.isFinite(data?.latitude) && Math.abs(data.latitude) <= 90 &&
    Number.isFinite(data.longitude) && Math.abs(data.longitude) <= 180;
}

function lookupLocal(ip) {
  if (!config.geoCityDb) return null;
  if (cityDb === undefined) {
    try {
      cityDb = new Reader(fs.readFileSync(config.geoCityDb));
    } catch (error) {
      console.error('Cannot load local city database:', error.message);
      cityDb = null;
    }
  }
  const record = cityDb?.get(ip);
  if (!hasCoordinates(record?.location)) return null;
  return {
    country: record.country?.names?.en,
    country_code: record.country?.iso_code,
    region: record.subdivisions?.[0]?.names?.en,
    city: record.city?.names?.en,
    latitude: record.location.latitude,
    longitude: record.location.longitude
  };
}

function coordinate(value) {
  return typeof value === 'string' && value.trim() ? Number(value) : value;
}

async function fetchGeoData(ip) {
  if (config.geoLocalOnly || Date.now() < retryAfter) return null;
  if (Date.now() < nextRequest) await delay(nextRequest - Date.now());
  nextRequest = Date.now() + config.geoRateLimit;
  try {
    const response = await fetch(`${config.geoApiUrl}/${ip}`, { signal: AbortSignal.timeout(5000) });
    if (response.status === 429) {
      const retry = response.headers.get('retry-after');
      const wait = Number(retry) * 1000 || Date.parse(retry) - Date.now();
      retryAfter = Date.now() + (wait > 0 ? wait : 3600000);
      console.warn('Geo API rate limited. Using local lookups during cooldown.');
      return null;
    }
    if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
    if (!response.ok) return null;
    const data = await response.json();
    if (data.success === false) return null;
    const geo = {
      country: data.country,
      country_code: data.country_code,
      region: data.region,
      city: data.city,
      latitude: coordinate(data.latitude),
      longitude: coordinate(data.longitude),
      isp: data.isp,
      timezone: typeof data.timezone === 'string' ? data.timezone : data.timezone?.id,
      country_flag: data.country_flag?.emoji
    };
    return hasCoordinates(geo) ? geo : null;
  } catch (error) {
    retryAfter = Date.now() + 60000;
    console.warn('Geo API unavailable. Using local lookups for one minute:', error.message);
    return null;
  }
}

// Keep each IP in the map until its lookup completes, including in-flight requests.
const pending = new Map();
let isProcessing = false;

async function drainQueue() {
  if (isProcessing) return;
  isProcessing = true;
  try {
    for (const [ip, job] of pending) {
      let result = null;
      try {
        const cached = getGeoCache(ip);
        if (hasCoordinates(cached) && cached.country_code !== 'XX') {
          result = cached;
        } else {
          const data = await fetchGeoData(ip) || lookupLocal(ip);
          if (data) {
            if (!data.isp && cached?.isp) data.isp = cached.isp;
            setGeoCache(ip, data);
            result = data;
          }
        }
      } catch (error) {
        console.error('Geo lookup failed:', error.message);
      } finally {
        pending.delete(ip);
        job.resolve(result);
      }
      // Local lookups and cache hits can finish synchronously in large bursts.
      if (pending.size) await yieldToServer();
    }
  } finally {
    isProcessing = false;
  }
}

function queueGeoLookup(ip) {
  if (isPrivateIp(ip)) return Promise.resolve(null);
  if (!pending.has(ip)) {
    const job = Promise.withResolvers();
    pending.set(ip, job);
    drainQueue();
    return job.promise;
  }
  return pending.get(ip).promise;
}

function queueGeoLookups(ips) {
  return Promise.all(ips.map(queueGeoLookup));
}

async function processUngelocatedIps(batchSize = 100, all = false) {
  let after = '';
  let processed = 0;
  do {
    const ips = getIpsNeedingGeo(batchSize, after);
    if (!ips.length) break;
    const results = await queueGeoLookups(ips);
    processed += results.filter(Boolean).length;
    // Advance past failed addresses as well. Retry them on the next pass.
    after = ips.at(-1);
    if (ips.length < batchSize) break;
  } while (all);
  return processed;
}

function getQueueStatus() {
  return { pending: pending.size, isProcessing };
}

module.exports = {
  getGeoData: queueGeoLookup,
  queueGeoLookup,
  queueGeoLookups,
  processUngelocatedIps,
  getQueueStatus
};
