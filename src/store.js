const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { loadConfig } = require('./config');
const { restoreCompanyLinks } = require('./company-links');

const config = loadConfig();
const dataDir = config.dataDir;
const stateFile = path.join(dataDir, 'state.json');
const screenshotDir = path.join(dataDir, 'screenshots');
fs.mkdirSync(screenshotDir, { recursive: true, mode: 0o700 });

function emptyState() {
  return { sites: [], exclusions: [], runs: [], companyJobs: [], companyLookupCache: {}, settings: { interaction: false } };
}

let state;
try {
  state = { ...emptyState(), ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) };
  if (!Array.isArray(state.sites) || !Array.isArray(state.exclusions) || !Array.isArray(state.runs) || !Array.isArray(state.companyJobs)
    || !state.companyLookupCache || typeof state.companyLookupCache !== 'object' || Array.isArray(state.companyLookupCache)) throw new Error('Ungültige Zustandsstruktur.');
} catch (error) {
  if (error.code !== 'ENOENT') throw new Error(`Zustandsdatei ${stateFile} konnte nicht geladen werden: ${error.message}`);
  state = emptyState();
}

function save() {
  const temp = `${stateFile}.${process.pid}.tmp`;
  const content = JSON.stringify(state, null, 2);
  fs.writeFileSync(temp, content, { mode: 0o600 });
  if (fs.existsSync(stateFile)) fs.copyFileSync(stateFile, `${stateFile}.bak`);
  let lastError;
  for (let attempt = 0; attempt < 7; attempt++) {
    try { fs.renameSync(temp, stateFile); return; }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      lastError = error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(50 * 2 ** attempt, 400));
    }
  }
  try {
    fs.writeFileSync(stateFile, content);
    try { fs.unlinkSync(temp); } catch {}
  }
  catch { throw lastError; }
}

let interrupted = restoreCompanyLinks(state);
for (const site of state.sites) {
  if (site.status === 'scanning') { site.status = site.result?.status === 'complete' ? 'complete' : 'pending'; interrupted = true; }
}
for (const run of state.runs) {
  if (!run.finishedAt && (!config.cloud || !Array.isArray(run.siteIds))) {
    run.finishedAt = new Date().toISOString(); run.interrupted = true; run.status = 'interrupted'; interrupted = true;
  }
}
for (const job of state.companyJobs) {
  if (!job.finishedAt && (!config.cloud || !Array.isArray(job.companies))) {
    job.finishedAt = new Date().toISOString(); job.status = 'interrupted'; interrupted = true;
  }
}
if (interrupted) save();

function getState() { return state; }
function id() { return randomUUID(); }

module.exports = { getState, save, id, screenshotDir, dataDir };
