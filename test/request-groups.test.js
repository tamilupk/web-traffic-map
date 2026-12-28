const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_PATH = ':memory:';
const { initDatabase, closeDatabase } = require('../src/db/schema');
const q = require('../src/db/queries');
const { createToken } = require('../src/auth/jwt');
const { createApp } = require('../src/index');

test('request groups count the full selection and paginate groups and paths independently', async t => {
  const db = initDatabase();
  t.after(closeDatabase);
  const app = createApp();
  const token = await createToken({ id: 1, email: 'reader@example.org' });
  const headers = { Authorization: 'Bearer ' + token };
  const get = async path => {
    const response = await app.request('/api/request-groups' + path, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  for (const endpoint of ['/api/request-groups', '/api/request-groups/1/paths']) {
    assert.equal((await app.request(endpoint)).status, 401);
    assert.equal((await app.request(endpoint + '?offset=-1', { headers })).status, 400);
  }
  const insert = db.prepare(`
    INSERT INTO logs(timestamp, timestamp_unix, host, client_ip, method, status, device_type, path)
    VALUES ('2026-01-01', 1767225600, 'example.org', ?, 'GET', ?, 'desktop', ?)
  `);
  const address = i => '203.0.113.' + i;
  const counts = [668, 257, 72, 2, 1];
  db.transaction(() => {
    for (let i = 1; i <= 65; i++) {
      q.setGeoCache(address(i), { country_code: 'US', latitude: 40, longitude: -90 });
    }
    for (let i = 0; i < 21881; i++) insert.run(address(i % 60 + 6), 200, '/' + i);
    counts.forEach((count, i) => {
      for (let n = 0; n < count; n++) insert.run(address(i + 1), 200, '/path-' + n);
    });
  })();
  const filters = { country: 'US', mapped: true };
  assert.equal(new Set(q.queryLogs(filters).map(r => r.client_ip)).size, 5);
  const first = await get('?country=US&mapped=true');
  assert.equal(first.total, 22881);
  assert.equal(first.total, q.getLocationData(filters)[0].request_count);
  assert.equal(first.unique_ips, 65);
  assert.equal(first.groups, 65);
  assert.equal(first.data[0].count, 668);
  assert.equal(first.data[0].path, undefined);
  // A live hit must not move or duplicate groups while paging.
  insert.run(address(5), 200, '/later');
  insert.run(address(1), 404, '/different-status');
  const last = await get('?country=US&mapped=true&offset=50&through=' + first.through);
  const groups = [...first.data, ...last.data];
  assert.equal(new Set(groups.map(row => row.client_ip)).size, 65);
  assert.equal(groups.reduce((sum, row) => sum + row.count, 0), 22881);
  const id = first.data[0].group_id;
  const paths = await get('/' + id + '/paths?country=US&mapped=true');
  assert.equal(paths.data.length, 50);
  assert.equal(paths.data[0].path, '/path-667');
  const finalPaths = await get('/' + id + '/paths?country=US&offset=650');
  assert.equal(finalPaths.data.length, 18);
  assert.equal(finalPaths.data.at(-1).path, '/path-0');
  assert.equal((await get('/' + id + '/paths?country=CA')).data.length, 0);
  assert.equal((await get('?exact_ip=' + address(1))).groups, 2);
  assert.equal((await get('?mapped=false')).total, 0);
  assert.equal((await get('?country=US&city_missing=true')).total, 22883);
  assert.equal((await get('?country=US&home_only=true')).total, 0);
});

test('network fallback uses local ASN data and excludes private addresses', { skip: !process.env.GEO_ASN_DB }, () => {
  const { networkOwner } = require('../src/geo/network');
  assert.ok(networkOwner('8.8.8.8'));
  assert.ok(networkOwner('2606:4700:4700::1111'));
  assert.equal(networkOwner('10.0.0.1'), null);
  assert.equal(networkOwner('invalid'), null);
});
