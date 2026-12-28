const { readFileSync } = require('node:fs');
const { Reader } = require('mmdb-lib');
const { isPrivateIp } = require('../config');

let reader;

// Resolve at display time so existing cached city records benefit immediately.
// The network operator may differ from the end user's ISP. Keep them separate.
function networkOwner(ip) {
  if (!process.env.GEO_ASN_DB || isPrivateIp(ip)) return null;
  if (reader === undefined) {
    try {
      reader = new Reader(readFileSync(process.env.GEO_ASN_DB));
    } catch (error) {
      reader = null;
      console.warn('Offline network database unavailable:', error.message);
    }
  }
  const entry = reader?.get(ip);
  return entry?.autonomous_system_organization || null;
}

module.exports = { networkOwner };
