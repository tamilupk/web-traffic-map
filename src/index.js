/**
 * Web Traffic Map - Main entry point
 * Initializes database, starts file watcher, and serves API + frontend
 * @module index
 */

const { Hono } = require('hono');
const { serve } = require('@hono/node-server');
const { serveStatic } = require('@hono/node-server/serve-static');
const { cors } = require('hono/cors');
const path = require('path');

const { config } = require('./config');
const { initDatabase, closeDatabase } = require('./db/schema');
const { createApiRoutes } = require('./api/routes');
const { startWatcher, stopWatcher } = require('./ingestion/watcher');
const { processUngelocatedIps } = require('./geo/lookup');
const { startThreatWorker } = require('./ingestion/threat-worker');
const { cleanupExpiredChallenges } = require('./db/queries');

/**
 * Create and configure the Hono application
 * @returns {Hono} Configured Hono app
 */
function createApp() {
  const app = new Hono();

  // Middleware
  // Invite tokens and log filters can appear in query strings. Keep them out of logs.
  app.use('*', async (c, next) => {
    c.header('Referrer-Policy', 'strict-origin');
    await next();
  });
  app.use('*', cors());

  // API routes
  app.route('/api', createApiRoutes());

  // Health check
  app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

  // Auth pages (public, no JWT)
  app.get('/login', serveStatic({ path: './public/login.html' }));
  app.get('/register', serveStatic({ path: './public/register.html' }));

  // Page routes
  app.get('/admin', serveStatic({ path: './public/admin.html' }));
  app.get('/threat-analysis', serveStatic({ path: './public/threats.html' }));

  // Expose only the browser files used by the UI, never the dependency tree.
  const assets = {
    'inter.woff2': '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
    'inter-license.txt': '@fontsource-variable/inter/LICENSE',
    'leaflet.js': 'leaflet/dist/leaflet.js',
    'leaflet.css': 'leaflet/dist/leaflet.css',
    'passkeys.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js',
    'topojson.js': 'topojson-client/dist/topojson-client.min.js',
    'world.json': 'world-atlas/countries-50m.json'
  };
  for (const [url, file] of Object.entries(assets)) {
    app.get('/assets/' + url, serveStatic({ path: './node_modules/' + file }));
  }

  // Serve static files from public directory
  app.use('/*', serveStatic({ root: './public' }));

  // Fallback to index.html for SPA routing
  app.get('*', serveStatic({ path: './public/index.html' }));

  return app;
}

/**
 * Initialize and start the application
 */
async function main() {
  console.log('='.repeat(50));
  console.log('Web Traffic Map Server');
  console.log('='.repeat(50));

  // Initialize database
  console.log('\nInitializing database...');
  initDatabase();
  console.log(`Database: ${config.dbPath}`);

  // Start threat worker
  startThreatWorker();

  // Start file watcher
  console.log('\nStarting log file watcher...');
  // The log processor already queues newly ingested addresses.
  startWatcher((count, filePath) => {
    console.log(`[Watcher] Ingested ${count} entries from ${path.basename(filePath)}`);
  });
  console.log(`Watching: ${config.logDir}/${config.logPattern}`);

  // Resume incomplete lookups after restarts. Wait for a pass to finish before
  // scheduling the next one so large backlogs cannot start overlapping scans.
  async function backfillGeo() {
    try {
      const processed = await processUngelocatedIps(100, true);
      if (processed) console.log(`[Geo] Processed ${processed} IPs`);
    } catch (error) {
      console.error('Error processing ungelocated IPs:', error);
    } finally {
      setTimeout(backfillGeo, 300000);
    }
  }
  setTimeout(backfillGeo, 2000);

  // Clean up expired WebAuthn challenges every 10 minutes
  setInterval(() => {
    try {
      cleanupExpiredChallenges();
    } catch (e) {
      console.error('Error cleaning up challenges:', e);
    }
  }, 600000);

  // Create and start server
  const app = createApp();

  console.log(`\nStarting server on port ${config.port}...`);
  serve({
    fetch: app.fetch,
    port: config.port,
    hostname: '0.0.0.0'
  }, (info) => {
    console.log(`\nServer running at http://localhost:${info.port}`);
    console.log('\nAuth Endpoints (public):');
    console.log('  POST /api/auth/register/options - WebAuthn registration options');
    console.log('  POST /api/auth/register/verify  - Verify registration');
    console.log('  POST /api/auth/login/options    - WebAuthn login options');
    console.log('  POST /api/auth/login/verify     - Verify login');
    console.log('\nProtected API Endpoints (JWT required):');
    console.log('  GET  /api/auth/me    - Current user info');
    console.log('  GET  /api/logs       - Query log entries');
    console.log('  GET  /api/stats      - Get statistics');
    console.log('  GET  /api/locations  - Get map location data');
    console.log('  GET  /api/domains    - List domains');
    console.log('  GET  /api/countries  - List countries');
    console.log('  GET  /api/status     - System status');
    console.log('  POST /api/geo/process - Process pending geo lookups');
    console.log('\n' + '='.repeat(50));
  });

  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('\nShutting down...');
    await stopWatcher();
    closeDatabase();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.log('\nShutting down...');
    await stopWatcher();
    closeDatabase();
    process.exit(0);
  });
}

// Importing createApp for checks must not start background workers or a listener.
if (require.main === module) {
  main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}

module.exports = { createApp };
