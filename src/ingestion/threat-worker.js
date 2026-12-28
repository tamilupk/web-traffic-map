const {
  isThreatEnabled, setThreatEnabled, getLastThreatScanTime, setLastThreatScanTime,
  getLogsForAnalysis, resetThreatAnalysis
} = require('../db/queries');
const { analyzeIpBehavior } = require('../geo/threat');
const { setTimeout: delay } = require('node:timers/promises');

const HOUR = 3600;
const BATCH_SIZE = 5;
let timer;
let scanning = false;
let resume;

function getThreatStatus() {
  return { enabled: isThreatEnabled(), scanning: scanning && !resume };
}

function setAnalyzerEnabled(enabled) {
  setThreatEnabled(enabled);
  if (enabled) {
    if (resume) resume();
    else void triggerThreatScan();
  }
}

// Keep the current window and position while paused. Only requests already
// in flight can finish. Do not mark a partial window as complete.
async function scanWindow(start) {
  const groups = getLogsForAnalysis(start, start + HOUR);
  for (let i = 0; i < groups.length; i += BATCH_SIZE) {
    while (!isThreatEnabled()) {
      await new Promise(resolve => { resume = resolve; });
      resume = undefined;
    }
    await Promise.all(groups.slice(i, i + BATCH_SIZE).map(group =>
      analyzeIpBehavior(group.ip, group.requests, start, group.host)
    ));
    // Let pause requests through even when all analysis is local.
    if (i + BATCH_SIZE < groups.length) await delay(1);
  }
  setLastThreatScanTime(start + HOUR);
}

async function triggerThreatScan() {
  if (scanning || !isThreatEnabled()) return;
  scanning = true;
  try {
    const now = Math.floor(Date.now() / 1000);
    for (let start = getLastThreatScanTime(); start + HOUR <= now; start += HOUR) {
      if (!isThreatEnabled()) break;
      await scanWindow(start);
      await delay(50);
    }
  } catch (error) {
    console.error('Threat scan interrupted. Will retry on next check.', error.message);
  } finally {
    scanning = false;
  }
}

function startThreatWorker() {
  if (timer) return;
  void triggerThreatScan();
  timer = setInterval(triggerThreatScan, 5 * 60 * 1000);
}

function rescanThreats() {
  if (!isThreatEnabled() || scanning) return false;
  resetThreatAnalysis();
  void triggerThreatScan();
  return true;
}

module.exports = { startThreatWorker, getThreatStatus, setAnalyzerEnabled, triggerThreatScan, rescanThreats };
