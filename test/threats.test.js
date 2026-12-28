const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'threat-test-'));
process.env.DB_PATH = path.join(temp, 'test.db');
for (const key of ['OPEN_AI_API_KEY', 'OPEN_AI_API_MODEL', 'OPEN_AI_API_URL']) delete process.env[key];
const { initDatabase, closeDatabase } = require('../src/db/schema');
const q = require('../src/db/queries');
const worker = require('../src/ingestion/threat-worker');
const { getLlmStatus, testLlm } = require('../src/geo/llm');
after(() => { closeDatabase(); fs.rmSync(temp, { recursive: true, force: true }); });

test('new installs stay paused, upgrades stay enabled and explicit preferences survive restarts', async () => {
  const db = initDatabase();
  db.prepare("INSERT INTO logs (timestamp, timestamp_unix, client_ip, host, path) VALUES ('test', ?, '192.0.2.1', 'example.org', '/admin')").run(Math.floor(Date.now() / 1000) - 4000);
  assert.equal(q.isThreatEnabled(), false);
  await worker.triggerThreatScan();
  assert.equal(q.getThreatTimeline().length, 0);
  closeDatabase();
  assert.equal(q.isThreatEnabled(), false);
  initDatabase().prepare("DELETE FROM app_state WHERE key='threat_enabled'").run();
  closeDatabase();
  assert.equal(q.isThreatEnabled(), true);
  await worker.triggerThreatScan();
  assert.equal(q.getThreatTimeline().length, 1);
  worker.setAnalyzerEnabled(false);
  closeDatabase();
  assert.equal(q.isThreatEnabled(), false);
  assert.equal(worker.rescanThreats(), false);
  assert.equal(q.getThreatTimeline().length, 1);
});

test('LLM checks diagnose settings without sending traffic or exposing private provider errors', async t => {
  assert.deepEqual(getLlmStatus(), { configured: false, issue: null });
  process.env.OPEN_AI_API_MODEL = 'test';
  assert.match(getLlmStatus().issue, /OPEN_AI_API_KEY/);
  process.env.OPEN_AI_API_KEY = 'private-test-value';
  process.env.OPEN_AI_API_URL = 'invalid';
  assert.match(getLlmStatus().issue, /OPEN_AI_API_URL/);
  delete process.env.OPEN_AI_API_URL;
  let status = 401;
  const request = t.mock.method(global, 'fetch', async () => status
    ? new Response('private-test-value', { status })
    : Response.json({ choices: [{ message: { content: '{"threat_found":false}' } }] }));
  for (const [code, pattern] of [[401, /API_KEY/], [404, /API_MODEL/], [429, /quota/], [503, /unavailable/]]) {
    status = code;
    assert.equal(await testLlm(), false);
    assert.match(getLlmStatus().issue, pattern);
    assert.doesNotMatch(JSON.stringify(getLlmStatus()), /private-test-value/);
  }
  status = 0;
  assert.equal(await testLlm(), true);
  assert.equal(getLlmStatus().issue, null);
  assert.equal(q.isThreatEnabled(), false);
  assert.doesNotMatch(request.mock.calls[0].arguments[1].body, /192\.0\.2\.1|example.org|private-test-value/);
});
