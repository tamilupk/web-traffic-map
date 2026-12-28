const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

process.env.DB_PATH = ':memory:';
const { config } = require('../src/config');
const { initDatabase, closeDatabase } = require('../src/db/schema');
const q = require('../src/db/queries');
const { createApp } = require('../src/index');
const { createToken } = require('../src/auth/jwt');

beforeEach(() => {
  initDatabase();
  config.geoRateLimit = 0;
  config.geoLocalOnly = false;
  config.geoCityDb = undefined;
  delete require.cache[require.resolve('../src/geo/lookup')];
});
afterEach(closeDatabase);

function log(ip) {
  initDatabase().prepare(`
    INSERT INTO logs (timestamp, timestamp_unix, client_ip, path, host)
    VALUES ('2026-01-01', 1767225600, ?, '/', 'example.org')
  `).run(ip);
}

test('all map levels and the sidebar agree on partial caches, zero coordinates and IP filters', async () => {
  for (const ip of ['8.8.8.8', '8.8.8.80', '8.8.8.80', '8.8.8.81', '8.8.8.82', '10.0.0.1']) log(ip);
  const place = { country: 'Test', country_code: 'TT', region: 'A', city: 'B' };
  q.setGeoCache('8.8.8.8', { ...place, latitude: null, longitude: 55 });
  q.setGeoCache('8.8.8.80', { ...place, latitude: 0, longitude: 6 });
  q.setGeoCache('8.8.8.81', { ...place, latitude: 3, longitude: 0 });
  q.setGeoCache('8.8.8.82', { ...place, latitude: 95, longitude: 1 });

  const app = createApp();
  const token = await createToken({ id: 1, email: 'test@example.org' });
  const get = async path => {
    const response = await app.request('/api/' + path, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const stats = await get('stats');
  assert.equal(stats.total, 6);
  assert.equal(stats.unique_ips, 5);
  assert.equal(stats.mapped_requests, 3);
  assert.equal(stats.mapped_ips, 2);
  for (const level of ['country', 'region', 'city', 'ip']) {
    const points = await get('locations?level=' + level);
    assert.equal(points.reduce((sum, p) => sum + p.request_count, 0), stats.mapped_requests);
    assert.equal(points.reduce((sum, p) => sum + p.unique_ips, 0), stats.mapped_ips);
    if (level !== 'ip') assert.deepEqual([points[0].latitude, points[0].longitude], [1, 4]);
  }
  assert.equal((await get('logs?mapped=false')).length, 3);
  assert.equal((await get('logs?exact_ip=8.8.8.8')).length, 1);
  assert.equal((await get('locations?ip=8.8.8.80'))[0].request_count, 2);
  assert.equal((await get('stats?region=other')).total, 0);
});

test('backfill advances past failures, skips local IPs, and repairs incomplete entries', async t => {
  const { processUngelocatedIps, queueGeoLookup } = require('../src/geo/lookup');
  for (const ip of ['10.0.0.1', '10.0.0.2', '::ffff:192.168.2.1', 'fd00::1', 'invalid', '2.2.2.2', '8.8.8.8']) log(ip);
  q.setGeoCache('8.8.8.8', { latitude: 0 });
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push(url);
    assert.ok(options.signal);
    return Response.json(url.endsWith('/2.2.2.2') ? { latitude: null } : { latitude: '0', longitude: '23' });
  });
  const revision = q.getTrafficRevision();
  assert.equal(await processUngelocatedIps(1, true), 1);
  assert.equal(q.getTrafficRevision(), revision + 1);
  assert.deepEqual(q.getIpsNeedingGeo(), ['2.2.2.2']);
  assert.equal(q.getGeoCache('8.8.8.8').latitude, 0);
  await queueGeoLookup('8.8.8.8');
  assert.equal(calls.length, 2);
});

test('concurrent lookups share a request and 429 pauses further API calls', async t => {
  const { queueGeoLookups, getQueueStatus } = require('../src/geo/lookup');
  const request = t.mock.method(global, 'fetch', async () => new Response('', { status: 429 }));
  const results = await queueGeoLookups(['8.8.8.8', '8.8.8.8', '1.1.1.1']);
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(results, [null, null, null]);
  assert.deepEqual(getQueueStatus(), { pending: 0, isProcessing: false });
  assert.equal(q.getGeoCache('8.8.8.8'), undefined);
});

test('offline fallback resolves IPv4 and IPv6', { skip: !process.env.GEO_CITY_DB }, async t => {
  config.geoCityDb = process.env.GEO_CITY_DB;
  const { queueGeoLookups } = require('../src/geo/lookup');
  const request = t.mock.method(global, 'fetch', async () => new Response('', { status: 429 }));
  const results = await queueGeoLookups(['8.8.8.8', '2606:4700:4700::1111']);
  assert.equal(request.mock.callCount(), 1);
  for (const data of results) {
    assert.ok(data.country_code && Number.isFinite(data.latitude) && Number.isFinite(data.longitude));
  }
});

test('coincident markers expose every IP, and live polling refreshes after a lookup without new hits', async t => {
  const dom = new JSDOM(readFileSync('public/index.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  for (const script of ['security', 'map', 'app']) {
    w.eval(readFileSync('public/js/' + script + '.js', 'utf8').replace("document.addEventListener('DOMContentLoaded', initApp);", ''));
  }
  const point = { latitude: 0, longitude: -21, request_count: 2, unique_ips: 1 };
  const markers = w.groupMarkers([
    { ...point, client_ip: '8.8.8.8' }, { ...point, client_ip: '8.8.8.80' },
    { ...point, longitude: null }, { ...point, latitude: -91 }
  ]);
  assert.equal(markers.length, 1);
  assert.equal(markers[0].request_count, 4);
  assert.equal(markers[0].unique_ips, 2);
  const clicked = [];
  w.showLocationData = address => clicked.push(address.client_ip);
  const popup = w.createPopupContent(markers[0]);
  popup.querySelectorAll('button').forEach(button => button.click());
  assert.deepEqual(clicked, ['8.8.8.8', '8.8.8.80']);

  let poll, revision = 1;
  w.setInterval = callback => { poll = callback; };
  w.fetchAPI = async () => ({ success: true, data: [], revision });
  const refresh = [];
  for (const fn of ['loadLocations', 'loadStats', 'loadCountries']) w[fn] = () => refresh.push(fn);
  await w.startLivePolling();
  await poll();
  assert.equal(refresh.length, 0);
  revision++;
  await poll();
  assert.equal(refresh.length, 3);
});

test('chart intervals cover the selected time range, including its last second', () => {
  const db = initDatabase();
  const insert = db.prepare("INSERT INTO logs(timestamp,timestamp_unix,client_ip) VALUES ('time', ?, '10.0.0.1')");
  const midnight = Date.parse('2026-01-01T00:00:00-05:00') / 1000;
  for (const seconds of [-1, 0, 3599, 3600, 86399, 86400]) insert.run(midnight + seconds);
  const stats = q.getStats({ start_date: '2026-01-01T00:00:00-05:00', end_date: '2026-01-01T23:59:59-05:00' });
  assert.equal(stats.activity.length, 24);
  assert.equal(stats.activity[0], 2);
  assert.equal(stats.activity[1], 1);
  assert.equal(stats.activity[23], 1);
  assert.equal(stats.activity.reduce((n, hits) => n + hits, 0), stats.total);
});

test('local-only mode never sends a public IP to the network', async t => {
  config.geoLocalOnly = true;
  const { queueGeoLookup } = require('../src/geo/lookup');
  const request = t.mock.method(global, 'fetch', async () => null);
  await queueGeoLookup('8.8.8.8');
  assert.equal(request.mock.callCount(), 0);
});

test('the bundled map has no edges across the date line', async t => {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  dom.window.topojson = require('topojson-client');
  dom.window.fetch = async () => ({ json: async () => require('world-atlas/countries-50m.json') });
  dom.window.eval(readFileSync('public/js/world.js', 'utf8'));
  const polygons = await dom.window.worldPolygons();
  assert.ok(polygons.length > 100);
  for (const [ring] of polygons) {
    assert.ok(ring.every(([lon], i) => Math.abs(lon - ring.at(i - 1)[0]) <= 180));
  }
});
