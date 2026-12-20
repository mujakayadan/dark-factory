const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json({ limit: '1mb' }));

// State storage
const stateDir = path.join(__dirname, '..', 'state');
const stateFile = path.join(stateDir, 'state.json');

// State loading and saving
function loadState() {
  try {
    if (fs.existsSync(stateFile)) {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    }
  } catch (e) {
    // Ignore errors, start fresh
  }
  return {
    highestDay: 0,
    teams: [],
    deployments: [],
    feedToken: null,
    scannerToken: null,
    opsToken: null,
    releases: [], // { ecosystem, package, version, day }
    advisories: [], // { advisory_id, ecosystem, package, ranges, severity, likelihood, published_day, exploited_day }
    scans: [], // { deployment_id, day, seq, packages }
    plans: [], // { day, slots, upgrades }
    exposures: [], // { deployment_id, advisory_id, ecosystem, package, version, opened_day }
    idempotency: {}, // { callerToken: { key: { path, body, status, response } } }
    yanks: [], // { ecosystem, package, version, day }
    freezes: [] // { deployment_id, from, until, day, by }
  };
}

function saveState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

// Global state
let state = loadState();

// ==================== ECOSYSTEM VERSION ORDERING ====================

const ECOSYSTEMS = ['plain', 'wren', 'heron', 'crane'];

// Helper: validate version format for plain ecosystem
function isValidPlainVersion(v) {
  if (typeof v !== 'string') return false;
  const versionPattern = /^(\d{1,9}|0)\.(\d{1,9}|0)\.(\d{1,9}|0)$/;
  if (!versionPattern.test(v)) return false;
  const parts = v.split('.');
  for (const part of parts) {
    if (part.length > 1 && part[0] === '0') return false;
  }
  return true;
}

// Helper: parse version for plain comparison
function parsePlainVersion(v) {
  return v.split('.').map(p => parseInt(p, 10));
}

// Helper: compare plain versions
function comparePlainVersions(a, b) {
  const pa = parsePlainVersion(a);
  const pb = parsePlainVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

// Wren version order
// Format: MAJOR.MINOR.PATCH[-pre][+build]
function _wrenOrder(v) {
  // Remove build metadata for comparison
  v = v.split('+')[0];
  const match = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
  if (!match) throw new Error('Invalid wren version');
  const [, major, minor, patch, prerelease] = match;
  const core = [parseInt(major), parseInt(minor), parseInt(patch)];
  if (!prerelease) {
    return [core, 1, []];
  }
  const ids = [];
  for (const id of prerelease.split('.')) {
    if (/^\d+$/.test(id)) {
      ids.push([1, parseInt(id)]);
    } else {
      ids.push([0, id]);
    }
  }
  return [core, 0, ids];
}

function compareWrenVersions(a, b) {
  const oa = _wrenOrder(a);
  const ob = _wrenOrder(b);
  
  // Compare core
  for (let i = 0; i < 3; i++) {
    if (oa[0][i] < ob[0][i]) return -1;
    if (oa[0][i] > ob[0][i]) return 1;
  }
  
  // No pre-release beats pre-release
  if (oa[1] !== ob[1]) return ob[1] - oa[1];
  
  // Compare prerelease ids
  const len = Math.min(oa[2].length, ob[2].length);
  for (let i = 0; i < len; i++) {
    const [ta, va] = oa[2][i];
    const [tb, vb] = ob[2][i];
    if (ta !== tb) return tb - ta; // numeric > alphanumeric
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  
  return oa[2].length - ob[2].length;
}

// Heron version order
// Format: [epoch!]release[pre|post|dev][number]
// release can be 1-5 numbers
function _heronOrder(v) {
  let epoch = 0;
  let release = '';
  let pre = null;
  let preN = 0;
  let other = null;
  let otherN = 0;
  
  if (v.includes('!')) {
    const parts = v.split('!');
    epoch = parseInt(parts[0]);
    v = parts[1];
  }
  
  // Check for suffix
  const match = /^(.+?)(a|b|rc)(\d+|\.)?|\.(post|dev)(\d+|\.)?$/.exec(v);
  if (match) {
    if (match[2]) { // a, b, rc
      release = v.substring(0, match.index);
      pre = match[2];
      preN = match[3] ? parseInt(match[3]) : 0;
    } else if (match[4]) { // post, dev
      release = v.substring(0, match.index);
      other = match[4];
      otherN = match[5] ? parseInt(match[5]) : 0;
    }
  } else {
    release = v;
  }
  
  const releaseNums = release.split('.').map(n => parseInt(n));
  while (releaseNums.length > 1 && releaseNums[releaseNums.length - 1] === 0) {
    releaseNums.pop();
  }
  
  const rank = { dev: 0, a: 1, b: 2, rc: 3, post: 5 };
  return [
    epoch,
    releaseNums,
    rank[pre || other || null],
    pre ? preN : otherN
  ];
}

function compareHeronVersions(a, b) {
  const oa = _heronOrder(a);
  const ob = _heronOrder(b);
  
  // Compare epoch
  if (oa[0] < ob[0]) return -1;
  if (oa[0] > ob[0]) return 1;
  
  // Compare release numbers
  const len = Math.max(oa[1].length, ob[1].length);
  for (let i = 0; i < len; i++) {
    const an = oa[1][i] || 0;
    const bn = ob[1][i] || 0;
    if (an < bn) return -1;
    if (an > bn) return 1;
  }
  
  // Compare suffix rank
  if (oa[2] < ob[2]) return -1;
  if (oa[2] > ob[2]) return 1;
  
  // Compare suffix numbers
  if (oa[3] < ob[3]) return -1;
  if (oa[3] > ob[3]) return 1;
  
  return 0;
}

// Crane version order
// Format: [epoch:]upstream[-revision]
function _craneOrder(v) {
  let epoch = 0;
  let upstream = v;
  let revision = '0';
  
  if (v.includes(':')) {
    const parts = v.split(':');
    epoch = parseInt(parts[0]);
    upstream = parts[1];
  }
  
  if (upstream.includes('-')) {
    const parts = upstream.split('-');
    upstream = parts[0];
    revision = parts.slice(1).join('-');
  }
  
  function weightChar(c) {
    if (c === '~') return -1;
    if (c === '.') return 300;
    if (c === '+') return 301;
    return c.charCodeAt(0);
  }
  
  function weightRun(run) {
    return run.split('').map(weightChar).concat(0);
  }
  
  function parsePart(part) {
    const runs = [];
    let letters = '';
    let digits = '';
    for (const c of part) {
      if (/\d/.test(c)) {
        if (letters) {
          runs.push([...weightRun(letters), 0]);
          letters = '';
        }
        digits += c;
      } else {
        if (digits) {
          runs.push([...weightRun(letters), parseInt(digits) || 0]);
          letters = '';
          digits = '';
        }
        letters += c;
      }
    }
    if (letters) runs.push([...weightRun(letters), 0]);
    if (digits) runs.push([...weightRun(letters), parseInt(digits) || 0]);
    return [...runs, [[0], 0]];
  }
  
  return [epoch, parsePart(upstream), parsePart(revision)];
}

function compareCraneVersions(a, b) {
  const oa = _craneOrder(a);
  const ob = _craneOrder(b);
  
  // Compare epoch
  if (oa[0] < ob[0]) return -1;
  if (oa[0] > ob[0]) return 1;
  
  // Compare upstream
  const ulen = Math.max(oa[1].length, ob[1].length);
  for (let i = 0; i < ulen; i++) {
    const arun = oa[1][i] || [[0], 0];
    const brun = ob[1][i] || [[0], 0];
    const alen = Math.max(arun.length, brun.length);
    for (let j = 0; j < alen; j++) {
      if (arun[j] < brun[j]) return -1;
      if (arun[j] > brun[j]) return 1;
    }
  }
  
  // Compare revision
  const rlen = Math.max(oa[2].length, ob[2].length);
  for (let i = 0; i < rlen; i++) {
    const arun = oa[2][i] || [[0], 0];
    const brun = ob[2][i] || [[0], 0];
    const alen = Math.max(arun.length, brun.length);
    for (let j = 0; j < alen; j++) {
      if (arun[j] < brun[j]) return -1;
      if (arun[j] > brun[j]) return 1;
    }
  }
  
  return 0;
}

// Version comparison dispatcher
function compareVersions(ecosystem, a, b) {
  switch (ecosystem) {
    case 'plain': return comparePlainVersions(a, b);
    case 'wren': return compareWrenVersions(a, b);
    case 'heron': return compareHeronVersions(a, b);
    case 'crane': return compareCraneVersions(a, b);
    default: return comparePlainVersions(a, b);
  }
}

// Helper: validate version for specific ecosystem
function isValidEcosystemVersion(ecosystem, v) {
  if (typeof v !== 'string') return false;
  if (v.length > 64) return false; // Max 64 chars per spec
  
  try {
    compareVersions(ecosystem, v, v); // Test if we can parse and compare
    return true;
  } catch (e) {
    return false;
  }
}

// Helper: check if version is inside a range (ecosystem-aware)
function versionInRange(ecosystem, v, range) {
  if (range.introduced !== null) {
    if (compareVersions(ecosystem, v, range.introduced) < 0) return false;
  }
  if (range.fixed !== null) {
    if (compareVersions(ecosystem, v, range.fixed) >= 0) return false;
  }
  return true;
}

// Helper: check if version is exposed to advisory
function isExposed(ecosystem, version, ranges) {
  for (const range of ranges) {
    if (versionInRange(ecosystem, version, range)) {
      return true;
    }
  }
  return false;
}

// Helper: check if version is yanked
function isYanked(ecosystem, package, version) {
  for (const y of state.yanks) {
    if (y.ecosystem === ecosystem && y.package === package) {
      if (compareVersions(ecosystem, version, y.version) === 0) return true;
    }
  }
  return false;
}

// Helper: check if deployment is frozen on a day
function isFrozen(deploymentId, day) {
  for (const f of state.freezes) {
    if (f.deployment_id === deploymentId && f.from <= day && f.until >= day) {
      return true;
    }
  }
  return false;
}

// Helper: check if day is in windows
function dayInWindows(day, windows) {
  return windows.includes(day % 7);
}

// Helper: get fix_by day based on severity
function getFixByDay(openedDay, severity) {
  if (severity >= 90) return openedDay + 7;
  if (severity >= 70) return openedDay + 30;
  if (severity >= 40) return openedDay + 90;
  return openedDay + 180;
}

// Helper: validate package name
function isValidPackageName(name) {
  if (typeof name !== 'string') return false;
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(name);
}

// Helper: validate id format
function isValidId(id) {
  if (typeof id !== 'string') return false;
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(id);
}

// Helper: check for duplicate packages in list
function hasDuplicatePackages(packages) {
  const seen = new Set();
  for (const pkg of packages) {
    if (seen.has(pkg.package)) return true;
    seen.add(pkg.package);
  }
  return false;
}

// Helper: update exposures for a new advisory
function updateExposuresForAdvisory(advisory) {
  for (const dep of state.deployments) {
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === dep.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    if (!lastScan) continue;
    
    for (const scanPkg of lastScan.packages) {
      if (scanPkg.package === advisory.package) {
        if (isExposed(advisory.ecosystem, scanPkg.version, advisory.ranges)) {
          const existingExposure = state.exposures.find(e => 
            e.deployment_id === dep.deployment_id && 
            e.advisory_id === advisory.advisory_id &&
            e.ecosystem === advisory.ecosystem &&
            e.package === advisory.package &&
            e.version === scanPkg.version
          );
          
          if (!existingExposure) {
            state.exposures.push({
              deployment_id: dep.deployment_id,
              advisory_id: advisory.advisory_id,
              ecosystem: advisory.ecosystem,
              package: advisory.package,
              version: scanPkg.version,
              opened_day: advisory.published_day,
              fixed_day: null,
              severity: advisory.severity,
              likelihood: advisory.likelihood,
              exploited_day: advisory.exploited_day
            });
          }
        }
      }
    }
  }
}

// Helper: recalculate all exposures
function recalculateExposures() {
  state.exposures = [];
  
  for (const advisory of state.advisories) {
    updateExposuresForAdvisory(advisory);
  }
}

// Helper: update exposures for a scan
function updateExposuresForScan(deploymentId, scanDay, packages) {
  // Remove exposures that are now fixed
  for (let i = state.exposures.length - 1; i >= 0; i--) {
    const exp = state.exposures[i];
    if (exp.deployment_id === deploymentId) {
      // Check if this package:version is still in the scan
      const stillInstalled = packages.some(p => 
        p.package === exp.package && compareVersions(p.ecosystem || 'plain', p.version, exp.version) === 0
      );
      if (!stillInstalled) {
        // Fix the exposure - it's no longer installed
        exp.fixed_day = scanDay;
      }
    }
  }
  
  // Check for new exposures
  for (const advisory of state.advisories) {
    if (advisory.exploited_day === null) {
      // Not yet exploited, skip for now
      continue;
    }
    
    for (const pkg of packages) {
      if (pkg.package === advisory.package) {
        if (isExposed(advisory.ecosystem, pkg.version, advisory.ranges)) {
          const existingExposure = state.exposures.find(e => 
            e.deployment_id === deploymentId &&
            e.advisory_id === advisory.advisory_id &&
            e.ecosystem === advisory.ecosystem &&
            e.package === advisory.package &&
            e.version === pkg.version
          );
          
          if (!existingExposure) {
            state.exposures.push({
              deployment_id: deploymentId,
              advisory_id: advisory.advisory_id,
              ecosystem: advisory.ecosystem,
              package: advisory.package,
              version: pkg.version,
              opened_day: scanDay,
              fixed_day: null,
              severity: advisory.severity,
              likelihood: advisory.likelihood,
              exploited_day: advisory.exploited_day
            });
          }
        }
      }
    }
  }
}

// Helper: generate error response
function errorResponse(code, message) {
  return { error: { code, message } };
}

// Custom JSON parsing with duplicate key check
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

app.use((req, res, next) => {
  if (req.is('application/json') && req.rawBody) {
    try {
      const text = req.rawBody.toString();
      const matches = text.match(/"([^"]+)"\s*:/g);
      if (matches) {
        const seen = new Set();
        for (const m of matches) {
          const key = m.slice(1, -2);
          if (seen.has(key)) {
            return res.status(422).json(errorResponse('validation_failed', 'duplicate key in request body'));
          }
          seen.add(key);
        }
      }
      req.body = JSON.parse(text);
    } catch (e) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid JSON'));
    }
  }
  next();
});

// Health check
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Internal test endpoints
app.post('/_test/reset', (req, res) => {
  const body = req.body;
  
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (!Array.isArray(body.teams)) {
    return res.status(422).json(errorResponse('validation_failed', 'teams must be an array'));
  }
  
  if (!Array.isArray(body.deployments)) {
    return res.status(422).json(errorResponse('validation_failed', 'deployments must be an array'));
  }
  
  if (typeof body.feed_token !== 'string' || body.feed_token === '') {
    return res.status(422).json(errorResponse('validation_failed', 'feed_token must be a non-empty string'));
  }
  
  if (typeof body.scanner_token !== 'string' || body.scanner_token === '') {
    return res.status(422).json(errorResponse('validation_failed', 'scanner_token must be a non-empty string'));
  }
  
  if (typeof body.ops_token !== 'string' || body.ops_token === '') {
    return res.status(422).json(errorResponse('validation_failed', 'ops_token must be a non-empty string'));
  }
  
  // Validate teams
  const teamIds = new Set();
  for (const team of body.teams) {
    if (!team.team_id || typeof team.team_id !== 'string') {
      return res.status(422).json(errorResponse('validation_failed', 'team_id must be a non-empty string'));
    }
    if (teamIds.has(team.team_id)) {
      return res.status(422).json(errorResponse('validation_failed', 'duplicate team_id'));
    }
    teamIds.add(team.team_id);
    if (!team.token || typeof team.token !== 'string') {
      return res.status(422).json(errorResponse('validation_failed', 'team token must be a non-empty string'));
    }
  }
  
  // Validate deployments
  for (const dep of body.deployments) {
    if (!dep.deployment_id || typeof dep.deployment_id !== 'string') {
      return res.status(422).json(errorResponse('validation_failed', 'deployment_id must be a non-empty string'));
    }
    if (!teamIds.has(dep.team_id)) {
      return res.status(422).json(errorResponse('validation_failed', 'deployment references unknown team'));
    }
    if (typeof dep.windows !== 'object' || !Array.isArray(dep.windows) || dep.windows.length === 0) {
      return res.status(422).json(errorResponse('validation_failed', 'windows must be a non-empty array'));
    }
    for (const w of dep.windows) {
      if (typeof w !== 'number' || w < 0 || w > 6) {
        return res.status(422).json(errorResponse('validation_failed', 'windows must be integers 0-6'));
      }
    }
    if (typeof dep.criticality !== 'number' || dep.criticality < 1 || dep.criticality > 5) {
      return res.status(422).json(errorResponse('validation_failed', 'criticality must be 1-5'));
    }
  }
  
  // Reset state
  state = {
    highestDay: 0,
    teams: body.teams.map(t => ({ team_id: t.team_id, token: t.token })),
    deployments: body.deployments.map(d => ({
      deployment_id: d.deployment_id,
      team_id: d.team_id,
      criticality: d.criticality,
      windows: d.windows
    })),
    feedToken: body.feed_token,
    scannerToken: body.scanner_token,
    opsToken: body.ops_token,
    releases: [],
    advisories: [],
    scans: [],
    plans: [],
    exposures: [],
    idempotency: {},
    yanks: [],
    freezes: []
  };
  
  saveState(state);
  res.status(204).send();
});

// Token validation helper
function checkAuth(req, allowedCallers) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return 401;
  }
  
  const token = authHeader.substring(7);
  
  if (allowedCallers.includes('feed') && token === state.feedToken) {
    return null;
  }
  if (allowedCallers.includes('scanner') && token === state.scannerToken) {
    return null;
  }
  if (allowedCallers.includes('ops') && token === state.opsToken) {
    return null;
  }
  
  // Team token check
  if (allowedCallers.includes('team')) {
    const team = state.teams.find(t => t.token === token);
    if (team) {
      req.teamId = team.team_id;
      return null;
    }
  }
  
  return 401;
}

function checkAuthWithTeam(req, res, allowedCallers) {
  const result = checkAuth(req, allowedCallers);
  if (result === 401) {
    return res.status(401).json(errorResponse('unauthenticated', 'invalid token'));
  }
  return null;
}

// Tokens endpoint
app.post('/tokens', (req, res) => {
  const token = req.headers.authorization;
  if (!token || token !== 'Bearer ' + state.opsToken) {
    return res.status(401).json(errorResponse('unauthenticated', 'invalid token'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate token data - must have exactly one of role, feed, scanner, or team_id
  const hasRole = 'role' in body;
  const hasFeed = 'feed' in body;
  const hasScanner = 'scanner' in body;
  const hasTeamId = 'team_id' in body;
  
  const callerCount = (hasRole ? 1 : 0) + (hasFeed ? 1 : 0) + (hasScanner ? 1 : 0) + (hasTeamId ? 1 : 0);
  if (callerCount !== 1) {
    return res.status(422).json(errorResponse('validation_failed', 'exactly one of role, feed, scanner, or team_id required'));
  }
  
  let callerType, callerId;
  if (hasRole) {
    if (body.role !== 'feed' && body.role !== 'scanner') {
      return res.status(422).json(errorResponse('validation_failed', 'role must be feed or scanner'));
    }
    if (body.token === undefined || body.token === null) {
      return res.status(422).json(errorResponse('validation_failed', 'token required'));
    }
    callerType = body.role;
    callerId = body.role;
  } else if (hasFeed) {
    if (body.token === undefined || body.token === null) {
      return res.status(422).json(errorResponse('validation_failed', 'token required'));
    }
    callerType = 'feed';
    callerId = 'feed';
  } else if (hasScanner) {
    if (body.token === undefined || body.token === null) {
      return res.status(422).json(errorResponse('validation_failed', 'token required'));
    }
    callerType = 'scanner';
    callerId = 'scanner';
  } else {
    if (!isValidId(body.team_id)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid team_id'));
    }
    if (body.token === undefined || body.token === null) {
      return res.status(422).json(errorResponse('validation_failed', 'token required'));
    }
    callerType = 'team';
    callerId = body.team_id;
    // Check team exists
    if (!state.teams.find(t => t.team_id === body.team_id)) {
      return res.status(404).json(errorResponse('not_found', 'team not found'));
    }
  }
  
  // Check token uniqueness
  const allTokens = [
    ...state.teams.map(t => t.token),
    state.feedToken, state.scannerToken, state.opsToken
  ];
  if (allTokens.includes(body.token)) {
    return res.status(409).json(errorResponse('token_taken', 'token already in use'));
  }
  
  // Update token
  if (callerType === 'feed') {
    state.feedToken = body.token;
  } else if (callerType === 'scanner') {
    state.scannerToken = body.token;
  } else {
    const team = state.teams.find(t => t.team_id === callerId);
    if (team) {
      team.token = body.token;
    }
  }
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({ token: { callerId: callerId, day: body.day } });
});

// Releases endpoint
app.post('/releases', (req, res) => {
  const authResult = checkAuth(req, ['feed']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate ecosystem - optional, defaults to plain
  const ecosystem = body.ecosystem;
  if (ecosystem !== undefined && ecosystem !== null) {
    if (ecosystem !== 'plain' && ecosystem !== 'wren' && ecosystem !== 'heron' && ecosystem !== 'crane') {
      return res.status(422).json(errorResponse('validation_failed', 'invalid ecosystem'));
    }
  }
  
  const eco = ecosystem || 'plain';
  
  // Validate package name
  if (!isValidPackageName(body.package)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
  }
  
  // Validate version for ecosystem
  if (!isValidEcosystemVersion(eco, body.version)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
  }
  
  // Check for duplicate (same ecosystem, package, and version)
  const existingRelease = state.releases.find(r => 
    r.ecosystem === eco && r.package === body.package && r.version === body.version
  );
  if (existingRelease) {
    return res.status(409).json(errorResponse('already_released', 'version already released'));
  }
  
  // Add release
  state.releases.push({
    ecosystem: eco,
    package: body.package,
    version: body.version,
    day: body.day
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(201).json({ release: { ecosystem: eco, package: body.package, version: body.version, day: body.day } });
});

// Advisories endpoint
app.post('/advisories', (req, res) => {
  const authResult = checkAuth(req, ['feed']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate advisory_id
  if (!isValidId(body.advisory_id)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid advisory_id'));
  }
  
  // Validate ecosystem - optional, defaults to plain
  const ecosystem = body.ecosystem;
  if (ecosystem !== undefined && ecosystem !== null) {
    if (ecosystem !== 'plain' && ecosystem !== 'wren' && ecosystem !== 'heron' && ecosystem !== 'crane') {
      return res.status(422).json(errorResponse('validation_failed', 'invalid ecosystem'));
    }
  }
  
  const eco = ecosystem || 'plain';
  
  // Check for duplicate
  const existing = state.advisories.find(a => a.advisory_id === body.advisory_id);
  if (existing) {
    return res.status(409).json(errorResponse('already_exists', 'advisory already exists'));
  }
  
  // Validate package name
  if (!isValidPackageName(body.package)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
  }
  
  // Validate ranges (1-10)
  if (!Array.isArray(body.ranges) || body.ranges.length < 1 || body.ranges.length > 10) {
    return res.status(422).json(errorResponse('validation_failed', 'ranges must be 1-10 items'));
  }
  
  for (const range of body.ranges) {
    if (typeof range !== 'object') {
      return res.status(422).json(errorResponse('validation_failed', 'range must be an object'));
    }
    if (range.introduced !== null && !isValidEcosystemVersion(eco, range.introduced)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid introduced version'));
    }
    if (range.fixed !== null && !isValidEcosystemVersion(eco, range.fixed)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid fixed version'));
    }
    if (range.introduced !== null && range.fixed !== null) {
      if (compareVersions(eco, range.introduced, range.fixed) >= 0) {
        return res.status(422).json(errorResponse('validation_failed', 'introduced must be older than fixed'));
      }
    }
  }
  
  // Validate severity (0-100)
  if (typeof body.severity !== 'number' || body.severity < 0 || body.severity > 100) {
    return res.status(422).json(errorResponse('validation_failed', 'severity must be 0-100'));
  }
  
  // Validate likelihood (0-1000)
  if (typeof body.likelihood !== 'number' || body.likelihood < 0 || body.likelihood > 1000) {
    return res.status(422).json(errorResponse('validation_failed', 'likelihood must be 0-1000'));
  }
  
  // Add advisory
  const advisory = {
    advisory_id: body.advisory_id,
    ecosystem: eco,
    package: body.package,
    ranges: body.ranges,
    severity: body.severity,
    likelihood: body.likelihood,
    published_day: body.day,
    exploited_day: null
  };
  
  state.advisories.push(advisory);
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  
  // Update deployments' exposures
  updateExposuresForAdvisory(advisory);
  
  saveState(state);
  
  res.status(201).json({ advisory: advisory });
});

// Exploited endpoint
app.post('/advisories/:advisory_id/exploited', (req, res) => {
  const authResult = checkAuth(req, ['feed']);
  if (authResult) return authResult;
  
  const advisory = state.advisories.find(a => a.advisory_id === req.params.advisory_id);
  if (!advisory) {
    return res.status(404).json(errorResponse('not_found', 'advisory not found'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  if (advisory.exploited_day !== null) {
    return res.status(409).json(errorResponse('already_exploited', 'advisory already exploited'));
  }
  
  advisory.exploited_day = body.day;
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  
  // Recalculate exposures
  recalculateExposures();
  
  saveState(state);
  
  res.status(200).json({ advisory: advisory });
});

// Yanks endpoint
app.post('/yanks', (req, res) => {
  const authResult = checkAuth(req, ['feed']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate ecosystem - optional
  const ecosystem = body.ecosystem;
  if (ecosystem !== undefined && ecosystem !== null) {
    if (ecosystem !== 'plain' && ecosystem !== 'wren' && ecosystem !== 'heron' && ecosystem !== 'crane') {
      return res.status(422).json(errorResponse('validation_failed', 'invalid ecosystem'));
    }
  }
  
  const eco = ecosystem || 'plain';
  
  // Validate package name
  if (!isValidPackageName(body.package)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
  }
  
  // Validate version
  if (!isValidEcosystemVersion(eco, body.version)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
  }
  
  // Check if release exists
  const existingRelease = state.releases.find(r => 
    r.ecosystem === eco && r.package === body.package && compareVersions(eco, r.version, body.version) === 0
  );
  
  if (!existingRelease) {
    return res.status(409).json(errorResponse('unknown_release', 'release not found'));
  }
  
  // Check if already yanked
  const existingYank = state.yanks.find(y => 
    y.ecosystem === eco && y.package === body.package && compareVersions(eco, y.version, body.version) === 0
  );
  
  if (existingYank) {
    return res.status(409).json(errorResponse('already_yanked', 'version already yanked'));
  }
  
  // Add yank
  state.yanks.push({
    ecosystem: eco,
    package: body.package,
    version: existingRelease.version, // Use original version text
    day: body.day
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({ yank: { ecosystem: eco, package: body.package, version: existingRelease.version, day: body.day } });
});

// Freezes endpoint
app.post('/freezes', (req, res) => {
  const authResult = checkAuth(req, ['team', 'ops']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (!body.deployment_id || typeof body.deployment_id !== 'string') {
    return res.status(422).json(errorResponse('validation_failed', 'deployment_id required'));
  }
  
  if (!body.from || typeof body.from !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'from day required'));
  }
  
  if (!body.until || typeof body.until !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'until day required'));
  }
  
  if (!body.day || typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day required'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Check if deployment exists
  let deployment = state.deployments.find(d => d.deployment_id === body.deployment_id);
  
  // If team caller, they can only freeze their own deployments
  if (req.teamId) {
    deployment = state.deployments.find(d => 
      d.deployment_id === body.deployment_id && d.team_id === req.teamId
    );
    if (!deployment) {
      return res.status(404).json(errorResponse('not_found', 'deployment not found or access denied'));
    }
  } else {
    if (!deployment) {
      return res.status(404).json(errorResponse('not_found', 'deployment not found'));
    }
  }
  
  // Validate range
  if (body.from < body.day) {
    return res.status(422).json(errorResponse('validation_failed', 'from must be >= day'));
  }
  
  if (body.until < body.from) {
    return res.status(422).json(errorResponse('validation_failed', 'until must be >= from'));
  }
  
  // Determine who froze it - ops or the team that owns the deployment
  const frozenBy = req.teamId ? req.teamId : 'ops';
  
  // Add freeze
  state.freezes.push({
    deployment_id: body.deployment_id,
    from: body.from,
    until: body.until,
    day: body.day,
    by: frozenBy
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(201).json({ freeze: { deployment_id: body.deployment_id, from: body.from, until: body.until, day: body.day } });
});

// Deployments endpoint - get single
app.get('/deployments/:deployment_id', (req, res) => {
  const authResult = checkAuthWithTeam(req, res, ['team', 'ops']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  // Get latest scan for this deployment
  const deploymentScans = state.scans
    .filter(s => s.deployment_id === req.params.deployment_id)
    .sort((a, b) => b.day - a.day || b.seq - a.seq);
  
  const lastScan = deploymentScans[0];
  const packages = lastScan ? lastScan.packages : [];
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: packages.map(p => ({ package: p.package, version: p.version })),
      last_scan_day: lastScan ? lastScan.day : null
    }
  });
});

// Deployments scans endpoint
app.post('/deployments/:deployment_id/scans', (req, res) => {
  const authResult = checkAuth(req, ['scanner']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate packages
  if (!Array.isArray(body.packages)) {
    return res.status(422).json(errorResponse('validation_failed', 'packages must be an array'));
  }
  
  // Check for duplicate packages
  if (hasDuplicatePackages(body.packages)) {
    return res.status(422).json(errorResponse('validation_failed', 'duplicate package in request'));
  }
  
  // Validate each package
  const releasesByPackage = {};
  for (const r of state.releases) {
    if (!releasesByPackage[r.package]) releasesByPackage[r.package] = [];
    releasesByPackage[r.package].push({ version: r.version, ecosystem: r.ecosystem });
  }
  
  for (const pkg of body.packages) {
    if (!isValidPackageName(pkg.package)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
    }
    if (!isValidEcosystemVersion(pkg.ecosystem || 'plain', pkg.version)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
    }
    // Check if version was released
    const pkgReleases = releasesByPackage[pkg.package];
    const eco = pkg.ecosystem || 'plain';
    if (!pkgReleases || !pkgReleases.some(r => r.ecosystem === eco && compareVersions(eco, r.version, pkg.version) === 0)) {
      return res.status(409).json(errorResponse('unknown_release', 'version has not been released'));
    }
  }
  
  // Store scan
  const scanSeq = state.scans.filter(s => s.deployment_id === req.params.deployment_id).length;
  state.scans.push({
    deployment_id: req.params.deployment_id,
    day: body.day,
    seq: scanSeq,
    packages: body.packages.map(p => ({ 
      ecosystem: p.ecosystem || 'plain',
      package: p.package, 
      version: p.version 
    }))
  });
  
  // Update exposures
  updateExposuresForScan(req.params.deployment_id, body.day, body.packages);
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: body.packages.map(p => ({ package: p.package, version: p.version })),
      last_scan_day: body.day
    }
  });
});

// Deployments changes endpoint
app.post('/deployments/:deployment_id/changes', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // At least one of criticality or windows required
  const hasCriticality = 'criticality' in body;
  const hasWindows = 'windows' in body;
  if (!hasCriticality && !hasWindows) {
    return res.status(422).json(errorResponse('validation_failed', 'at least one of criticality or windows required'));
  }
  
  if (hasCriticality) {
    if (typeof body.criticality !== 'number' || body.criticality < 1 || body.criticality > 5) {
      return res.status(422).json(errorResponse('validation_failed', 'criticality must be 1-5'));
    }
    deployment.criticality = body.criticality;
  }
  
  if (hasWindows) {
    if (!Array.isArray(body.windows) || body.windows.length === 0) {
      return res.status(422).json(errorResponse('validation_failed', 'windows must be a non-empty array'));
    }
    for (const w of body.windows) {
      if (typeof w !== 'number' || w < 0 || w > 6) {
        return res.status(422).json(errorResponse('validation_failed', 'windows must be integers 0-6'));
      }
    }
    deployment.windows = body.windows;
  }
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: [],
      last_scan_day: null
    }
  });
});

// Get advisory
app.get('/advisories/:advisory_id', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const advisory = state.advisories.find(a => a.advisory_id === req.params.advisory_id);
  if (!advisory) {
    return res.status(404).json(errorResponse('not_found', 'advisory not found'));
  }
  
  res.status(200).json({ advisory: advisory });
});

// Yanks endpoint
app.post('/yanks', (req, res) => {
  const authResult = checkAuth(req, ['feed']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate ecosystem - optional
  const ecosystem = body.ecosystem;
  if (ecosystem !== undefined && ecosystem !== null) {
    if (ecosystem !== 'plain' && ecosystem !== 'wren' && ecosystem !== 'heron' && ecosystem !== 'crane') {
      return res.status(422).json(errorResponse('validation_failed', 'invalid ecosystem'));
    }
  }
  
  const eco = ecosystem || 'plain';
  
  // Validate package name
  if (!isValidPackageName(body.package)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
  }
  
  // Validate version
  if (!isValidEcosystemVersion(eco, body.version)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
  }
  
  // Check if release exists
  const existingRelease = state.releases.find(r => 
    r.ecosystem === eco && r.package === body.package && compareVersions(eco, r.version, body.version) === 0
  );
  
  if (!existingRelease) {
    return res.status(409).json(errorResponse('unknown_release', 'release not found'));
  }
  
  // Check if already yanked
  const existingYank = state.yanks.find(y => 
    y.ecosystem === eco && y.package === body.package && compareVersions(eco, y.version, body.version) === 0
  );
  
  if (existingYank) {
    return res.status(409).json(errorResponse('already_yanked', 'version already yanked'));
  }
  
  // Add yank
  state.yanks.push({
    ecosystem: eco,
    package: body.package,
    version: existingRelease.version, // Use original version text
    day: body.day
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({ yank: { ecosystem: eco, package: body.package, version: existingRelease.version, day: body.day } });
});

// Freezes endpoint
app.post('/freezes', (req, res) => {
  const authResult = checkAuth(req, ['team', 'ops']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (!body.deployment_id || typeof body.deployment_id !== 'string') {
    return res.status(422).json(errorResponse('validation_failed', 'deployment_id required'));
  }
  
  if (!body.from || typeof body.from !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'from day required'));
  }
  
  if (!body.until || typeof body.until !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'until day required'));
  }
  
  if (!body.day || typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day required'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Check if deployment exists
  let deployment = state.deployments.find(d => d.deployment_id === body.deployment_id);
  
  // If team caller, they can only freeze their own deployments
  if (req.teamId) {
    deployment = state.deployments.find(d => 
      d.deployment_id === body.deployment_id && d.team_id === req.teamId
    );
    if (!deployment) {
      return res.status(404).json(errorResponse('not_found', 'deployment not found or access denied'));
    }
  } else {
    if (!deployment) {
      return res.status(404).json(errorResponse('not_found', 'deployment not found'));
    }
  }
  
  // Validate range
  if (body.from < body.day) {
    return res.status(422).json(errorResponse('validation_failed', 'from must be >= day'));
  }
  
  if (body.until < body.from) {
    return res.status(422).json(errorResponse('validation_failed', 'until must be >= from'));
  }
  
  // Determine who froze it - ops or the team that owns the deployment
  const frozenBy = req.teamId ? req.teamId : 'ops';
  
  // Add freeze
  state.freezes.push({
    deployment_id: body.deployment_id,
    from: body.from,
    until: body.until,
    day: body.day,
    by: frozenBy
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(201).json({ freeze: { deployment_id: body.deployment_id, from: body.from, until: body.until, day: body.day } });
});

// Deployments endpoint - get single
app.get('/deployments/:deployment_id', (req, res) => {
  const authResult = checkAuthWithTeam(req, res, ['team', 'ops']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  // Get latest scan for this deployment
  const deploymentScans = state.scans
    .filter(s => s.deployment_id === req.params.deployment_id)
    .sort((a, b) => b.day - a.day || b.seq - a.seq);
  
  const lastScan = deploymentScans[0];
  const packages = lastScan ? lastScan.packages : [];
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: packages.map(p => ({ package: p.package, version: p.version })),
      last_scan_day: lastScan ? lastScan.day : null
    }
  });
});

// Deployments scans endpoint
app.post('/deployments/:deployment_id/scans', (req, res) => {
  const authResult = checkAuth(req, ['scanner']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Validate packages
  if (!Array.isArray(body.packages)) {
    return res.status(422).json(errorResponse('validation_failed', 'packages must be an array'));
  }
  
  // Check for duplicate packages
  if (hasDuplicatePackages(body.packages)) {
    return res.status(422).json(errorResponse('validation_failed', 'duplicate package in request'));
  }
  
  // Validate each package
  const releasesByPackage = {};
  for (const r of state.releases) {
    if (!releasesByPackage[r.package]) releasesByPackage[r.package] = [];
    releasesByPackage[r.package].push({ version: r.version, ecosystem: r.ecosystem });
  }
  
  for (const pkg of body.packages) {
    if (!isValidPackageName(pkg.package)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
    }
    if (!isValidEcosystemVersion(pkg.ecosystem || 'plain', pkg.version)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
    }
    // Check if version was released
    const pkgReleases = releasesByPackage[pkg.package];
    const eco = pkg.ecosystem || 'plain';
    if (!pkgReleases || !pkgReleases.some(r => r.ecosystem === eco && compareVersions(eco, r.version, pkg.version) === 0)) {
      return res.status(409).json(errorResponse('unknown_release', 'version has not been released'));
    }
  }
  
  // Store scan
  const scanSeq = state.scans.filter(s => s.deployment_id === req.params.deployment_id).length;
  state.scans.push({
    deployment_id: req.params.deployment_id,
    day: body.day,
    seq: scanSeq,
    packages: body.packages.map(p => ({ 
      ecosystem: p.ecosystem || 'plain',
      package: p.package, 
      version: p.version 
    }))
  });
  
  // Update exposures
  updateExposuresForScan(req.params.deployment_id, body.day, body.packages);
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: body.packages.map(p => ({ package: p.package, version: p.version })),
      last_scan_day: body.day
    }
  });
});

// Deployments changes endpoint
app.post('/deployments/:deployment_id/changes', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // At least one of criticality or windows required
  const hasCriticality = 'criticality' in body;
  const hasWindows = 'windows' in body;
  if (!hasCriticality && !hasWindows) {
    return res.status(422).json(errorResponse('validation_failed', 'at least one of criticality or windows required'));
  }
  
  if (hasCriticality) {
    if (typeof body.criticality !== 'number' || body.criticality < 1 || body.criticality > 5) {
      return res.status(422).json(errorResponse('validation_failed', 'criticality must be 1-5'));
    }
    deployment.criticality = body.criticality;
  }
  
  if (hasWindows) {
    if (!Array.isArray(body.windows) || body.windows.length === 0) {
      return res.status(422).json(errorResponse('validation_failed', 'windows must be a non-empty array'));
    }
    for (const w of body.windows) {
      if (typeof w !== 'number' || w < 0 || w > 6) {
        return res.status(422).json(errorResponse('validation_failed', 'windows must be integers 0-6'));
      }
    }
    deployment.windows = body.windows;
  }
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: [],
      last_scan_day: null
    }
  });
});

// Exposures endpoint with ecosystem filter
app.get('/exposures', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const { ecosystem } = req.query;
  
  let exposures = state.exposures;
  
  if (ecosystem && ecosystem !== 'all') {
    exposures = exposures.filter(e => e.ecosystem === ecosystem);
  }
  
  res.status(200).json({ exposures: exposures });
});

// Plans endpoint
app.get('/plans', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const limit = Math.min(req.body && req.body.limit || 100, 1000);
  res.status(200).json({ plans: state.plans.slice(-limit) });
});

app.post('/plans', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  const upgrades = [];
  let totalSlots = 0;
  const ecosystemSlots = {};
  
  for (const upgrade of body.upgrades || []) {
    const eco = upgrade.ecosystem || 'plain';
    upgrades.push({ ecosystem: eco, package: upgrade.package, version: upgrade.version });
    
    const key = eco + ':' + upgrade.version;
    if (!ecosystemSlots[key]) {
      ecosystemSlots[key] = true;
      totalSlots += 1;
    }
  }
  
  const plan = { day: body.day, slots: totalSlots, upgrades: upgrades };
  state.plans.push(plan);
  res.status(201).json({ plan: plan });
});

// Summary endpoint
app.get('/summary', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const openExposures = state.exposures.filter(e => !e.fixed_day).length;
  const overdueExposures = state.exposures.filter(e => 
    !e.fixed_day && state.highestDay >= getFixByDay(e.opened_day, e.severity)
  ).length;
  const exploitedOpen = state.exposures.filter(e => 
    e.exploited_day !== null && !e.fixed_day
  ).length;
  
  let riskScore = 0;
  for (const exp of state.exposures) {
    if (!exp.fixed_day) riskScore += exp.severity;
  }
  
  res.status(200).json({
    summary: {
      day: state.highestDay,
      open_exposures: openExposures,
      overdue: overdueExposures,
      exploited_open: exploitedOpen,
      risk: riskScore
    }
  });
});

// Export endpoint
app.get('/export', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  res.status(200).json({ state: state });
});

// Import endpoint
app.post('/import', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object' || !body.state) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  const requiredKeys = ['highestDay', 'teams', 'deployments', 'feedToken', 'scannerToken', 'opsToken', 'releases', 'advisories', 'scans', 'plans', 'exposures', 'idempotency', 'yanks', 'freezes'];
  for (const key of requiredKeys) {
    if (!(key in body.state)) {
      return res.status(422).json(errorResponse('validation_failed', 'missing key: ' + key));
    }
  }
  
  state = JSON.parse(JSON.stringify(body.state));
  saveState(state);
  res.status(200).json({ message: 'imported' });
});

// Dashboard endpoint
app.get('/dashboard', (req, res) => {
  const { token } = req.query;
  
  if (!token || typeof token !== 'string') {
    return res.status(401).send('Unauthorized');
  }
  
  const isOpsToken = token === state.opsToken || 
    state.teams.some(t => t.token === token) ||
    token === state.feedToken || token === state.scannerToken;
  
  if (!isOpsToken) {
    return res.status(401).send('Unauthorized');
  }
  
  const openExposures = state.exposures.filter(e => !e.fixed_day).length;
  const overdueExposures = state.exposures.filter(e => 
    !e.fixed_day && state.highestDay >= getFixByDay(e.opened_day, e.severity)
  ).length;
  const exploitedOpen = state.exposures.filter(e => 
    e.exploited_day !== null && !e.fixed_day
  ).length;
  
  let riskScore = 0;
  for (const exp of state.exposures) {
    if (!exp.fixed_day) riskScore += exp.severity;
  }
  
  let exposuresHtml = '<h2>Exposures (' + openExposures + ')</h2><table><thead><tr><th>Deployment</th><th>Advisory</th><th>Package</th><th>Version</th><th>Ecosystem</th><th>Opened</th><th>Severity</th><th>Exploited</th></tr></thead><tbody>';
  
  for (const e of state.exposures) {
    const expOverdue = !e.fixed_day && state.highestDay >= getFixByDay(e.opened_day, e.severity);
    const expExploited = e.exploited_day !== null;
    exposuresHtml += '<tr data-testid="exposure-' + e.deployment_id + '-' + e.advisory_id + '"><td>' + e.deployment_id + '</td><td>' + e.advisory_id + '</td><td>' + e.package + '</td><td>' + e.version + '</td><td>' + e.ecosystem + '</td><td>' + e.opened_day + '</td><td>' + e.severity + '</td><td>' + (expExploited ? e.exploited_day : '-') + '</td></tr>';
  }
  
  exposuresHtml += '</tbody></table>';
  
  const dashboardHtml = '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Exposure Dashboard</title><style>body{font-family:Arial,sans-serif;margin:20px;background:#1a1a2e;color:#eee;}.header{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;}.summary{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:20px;}.card{background:#16213e;padding:15px;border-radius:8px;}.card h3{margin:0 0 10px 0;font-size:14px;color:#888;}.card .value{font-size:24px;font-weight:bold;}.card .value.overdue{color:#e94560;}.card .value.exploited{color:#ff0000;}.card .value.risk{color:#ffd700;}.filters{margin-top:20px;}.exposures{margin-top:20px;}table{width:100%;border-collapse:collapse;margin-top:10px;}th,td{padding:10px;text-align:left;border-bottom:1px solid #333;}th{background:#16213e;}</style></head><body><div class="header"><h1>Exposure Dashboard</h1><div><span class="token" data-testid="dashboard-token">' + token.substring(0, 8) + '...</span><button data-testid="dashboard-refresh" onclick="location.reload()">Refresh</button><button data-testid="dashboard-open" onclick="document.getElementById(&quot;exposures-container&quot;).classList.toggle(&quot;hidden&quot;)">Toggle Exposures</button></div></div><div class="summary"><div class="card"><h3>Open Exposures</h3><div class="value" data-testid="summary-open-exposures">' + openExposures + '</div></div><div class="card"><h3>Overdue</h3><div class="value overdue" data-testid="summary-overdue">' + overdueExposures + '</div></div><div class="card"><h3>Exploited (Open)</h3><div class="value exploited" data-testid="summary-exploited-open">' + exploitedOpen + '</div></div><div class="card"><h3>Risk</h3><div class="value risk" data-testid="summary-risk">' + riskScore + '</div></div></div><div class="filters"><label>Ecosystem:</label><select data-testid="exposures-ecosystem"><option value="all">All</option><option value="plain">Plain</option><option value="wren">Wren</option><option value="heron">Heron</option><option value="crane">Crane</option></select></div><div class="exposures" id="exposures-container" data-testid="exposures">' + exposuresHtml + '</div></body></html>';
  
  res.status(200).send(dashboardHtml);
});

// Not found handler
app.use((req, res) => {
  res.status(404).json(errorResponse('not_found', 'endpoint not found'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json(errorResponse('internal_error', 'internal server error'));
});

// Start server
const port = process.env.PORT || 8000;
const server = app.listen(port, () => {
  console.log('Server running on port ' + port);
});

module.exports = { app, server, loadState, saveState, state };
