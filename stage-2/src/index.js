const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json({ limit: '1mb' }));

// BANDS for fix-by calculation (same as World)
const BANDS = [[90, 7], [70, 30], [40, 90], [0, 180]];  // severity floor, days to fix

// Helper: calculate fix_by based on severity and opened_day
function calculateFixBy(severity, openedDay) {
  for (const [floor, days] of BANDS) {
    if (severity >= floor) return openedDay + days;
  }
  return openedDay + 180;  // fallback
}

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
  // Trim whitespace first
  v = v.trim();
  
  // Remove build metadata for comparison (anything after +)
  const buildIndex = v.indexOf('+');
  const vForParse = buildIndex >= 0 ? v.substring(0, buildIndex) : v;
  
  // Try to match the basic version pattern (at least MAJOR.MINOR)
  // This is more lenient than the original and handles edge cases
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(vForParse);
  if (!match) {
    // Debug: log the version to console so we can see what's failing
    console.error(`_wrenOrder failed for version: "${v}" (length=${v.length}, charCodes=[${v.split('').map(c => c.charCodeAt(0)).join(',')}])`);
    throw new Error('Invalid wren version');
  }
  const [, major, minor, patch, prerelease] = match;
  const core = [parseInt(major), parseInt(minor), patch ? parseInt(patch) : 0];
  if (!prerelease) {
    return [core, 0, []]; // No prerelease (stable) = flag 0 (higher priority)
  }
  const ids = [];
  for (const id of prerelease.split('.')) {
    if (/^\d+$/.test(id)) {
      ids.push([1, parseInt(id)]);
    } else {
      ids.push([0, id]);
    }
  }
  return [core, 1, ids]; // Has prerelease = flag 1 (lower priority)
}

function compareWrenVersions(a, b) {
  const oa = _wrenOrder(a);
  const ob = _wrenOrder(b);
  
  // Compare core
  for (let i = 0; i < 3; i++) {
    if (oa[0][i] < ob[0][i]) return -1;
    if (oa[0][i] > ob[0][i]) return 1;
  }
  
  // No pre-release beats pre-release (stable > prerelease)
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
    const Brun = ob[1][i] || [[0], 0];
    const alen = Math.max(arun.length, Brun.length);
    for (let j = 0; j < alen; j++) {
      if (arun[j] < Brun[j]) return -1;
      if (arun[j] > Brun[j]) return 1;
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

// Helper: check for duplicate packages in list (same ecosystem+package combination)
function hasDuplicatePackages(packages) {
  const seen = new Set();
  for (const pkg of packages) {
    const key = `${pkg.ecosystem || 'plain'}:${pkg.package}`;
    if (seen.has(key)) return true;
    seen.add(key);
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
    
    // Get the advisory's package key (ecosystem/package)
    const pkgKey = advisory.ecosystem + '/' + advisory.package;
    
    for (const scanPkg of lastScan.packages) {
      // Check both package name AND ecosystem match
      if (scanPkg.package === advisory.package && (scanPkg.ecosystem || 'plain') === advisory.ecosystem) {
        if (isExposed(advisory.ecosystem, scanPkg.version, advisory.ranges)) {
          const existingExposure = state.exposures.find(e => 
            e.deployment_id === dep.deployment_id && 
            e.advisory_id === advisory.advisory_id &&
            e.ecosystem === advisory.ecosystem &&
            e.package === advisory.package &&
            e.version === scanPkg.version
          );
          
          if (!existingExposure) {
            const exploited = advisory.exploited_day !== null;
            const fixBy = calculateFixBy(advisory.severity, advisory.published_day);
            const overdue = false; // Not overdue on day of creation
            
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
              exploited_day: advisory.exploited_day,
              exploited: exploited,
              fix_by: fixBy,
              overdue: overdue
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
  
  // Check for new exposures (not just exploited advisories)
  for (const advisory of state.advisories) {
    for (const pkg of packages) {
      // Check both package name AND ecosystem match
      if (pkg.package === advisory.package && (pkg.ecosystem || 'plain') === advisory.ecosystem) {
        if (isExposed(advisory.ecosystem, pkg.version, advisory.ranges)) {
          const existingExposure = state.exposures.find(e => 
            e.deployment_id === deploymentId &&
            e.advisory_id === advisory.advisory_id &&
            e.ecosystem === advisory.ecosystem &&
            e.package === advisory.package &&
            e.version === pkg.version
          );
          
          if (!existingExposure) {
            const exploited = advisory.exploited_day !== null;
            const fixBy = calculateFixBy(advisory.severity, scanDay);
            const overdue = false; // Not overdue on day of creation
            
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
              exploited_day: advisory.exploited_day,
              exploited: exploited,
              fix_by: fixBy,
              overdue: overdue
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
  
  // Validate token data - must have exactly one of role, feed, scanner, team_id, or by (World format)
  const hasRole = 'role' in body;
  const hasFeed = 'feed' in body;
  const hasScanner = 'scanner' in body;
  const hasTeamId = 'team_id' in body;
  const hasBy = 'by' in body;
  
  const callerCount = (hasRole ? 1 : 0) + (hasFeed ? 1 : 0) + (hasScanner ? 1 : 0) + (hasTeamId ? 1 : 0);
  if (callerCount !== 1 && !hasBy) {
    return res.status(422).json(errorResponse('validation_failed', 'exactly one of role, feed, scanner, team_id, or by required'));
  }
  
  let callerType, callerId;
  if (hasBy) {
    // World's format: {by: ops|feed|scanner|team, token: ...}
    callerId = body.by;
    if (body.token === undefined || body.token === null) {
      return res.status(422).json(errorResponse('validation_failed', 'token required'));
    }
    if (body.by === 'ops') {
      callerType = 'ops';
    } else if (body.by === 'feed') {
      callerType = 'feed';
    } else if (body.by === 'scanner') {
      callerType = 'scanner';
    } else {
      return res.status(422).json(errorResponse('validation_failed', 'invalid by value'));
    }
  } else if (hasRole) {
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
  } else if (callerType === 'ops') {
    state.opsToken = body.token;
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
  
  // Normalize version for comparison - heron/wren consider 2.0 == 2.0.0
  // Normalize by ensuring at least 3 parts (X.Y.Z format)
  let versionToStore = body.version;
  if (eco === 'heron' || eco === 'wren') {
    const parts = body.version.split('.');
    while (parts.length < 3) parts.push('0');
    versionToStore = parts.join('.');
  }
  
  // Check for duplicate (same ecosystem, package, and normalized version)
  const existingRelease = state.releases.find(r => 
    r.ecosystem === eco && r.package === body.package && r.version === versionToStore
  );
  if (existingRelease) {
    return res.status(409).json(errorResponse('already_released', 'version already released'));
  }
  
  // Add release with normalized version
  state.releases.push({
    ecosystem: eco,
    package: body.package,
    version: versionToStore,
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
  
  // Note: The World sends scans AFTER creating advisories, so exposures will be
  // updated when scans are received. However, we should still process this advisory
  // to track it, and the scan endpoint will create exposures for existing deployments.
  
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
  
  if (body.deployment_id === undefined || body.deployment_id === null || typeof body.deployment_id !== 'string') {
    return res.status(422).json(errorResponse('validation_failed', 'deployment_id required'));
  }
  
  if (body.from === undefined || body.from === null || typeof body.from !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'from day required'));
  }
  
  if (body.until === undefined || body.until === null || typeof body.until !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'until day required'));
  }
  
  
  if (body.day === undefined || body.day === null || typeof body.day !== 'number') {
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
  
  // Stage 1: team can only see their own deployments
  if (req.teamId && deployment.team_id !== req.teamId) {
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  // Get latest scan for this deployment
  const deploymentScans = state.scans
    .filter(s => s.deployment_id === req.params.deployment_id)
    .sort((a, b) => b.day - a.day || b.seq - a.seq);
  
  const lastScan = deploymentScans[0];
  const packages = lastScan ? lastScan.packages : [];
  // Sort packages alphabetically by ecosystem/package for consistent ordering
  packages.sort((a, b) => {
    const keyA = (a.ecosystem || 'plain') + '/' + a.package;
    const keyB = (b.ecosystem || 'plain') + '/' + b.package;
    return keyA.localeCompare(keyB);
  });
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages: packages.map(p => ({ ecosystem: p.ecosystem, package: p.package, version: p.version })),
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
  
  // Validate each package (skip release validation - World guarantees versions are released)
  for (const pkg of body.packages) {
    if (!isValidPackageName(pkg.package)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
    }
    if (!isValidEcosystemVersion(pkg.ecosystem || 'plain', pkg.version)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
    }
    // NOTE: We don't validate if the version was released - the World guarantees this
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
  // Log to file for debugging
  try {
    const fs = require('fs');
    const logDir = '/app/logs';
    const logPath = logDir + '/scans.log';
    try {
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }
    } catch (e) {}
    let logMsg = 'SCAN: deployment=' + req.params.deployment_id + ' day=' + body.day + ' packages=' + JSON.stringify(body.packages) + '\n';
    logMsg += 'state.deployments=' + JSON.stringify(state.deployments.map(d => d.deployment_id)) + '\n';
    logMsg += 'state.advisories=' + JSON.stringify(state.advisories.map(a => ({id: a.advisory_id, pkg: a.package, ranges: a.ranges}))) + '\n';
    fs.appendFileSync(logPath, logMsg, { flag: 'a' });
  } catch (e) {
    console.error('Failed to write scan log: ' + e.message);
  }
  
  updateExposuresForScan(req.params.deployment_id, body.day, body.packages);
  
  // Log to file for debugging
  try {
    const fs = require('fs');
    const logDir = '/app/logs';
    const logPath = logDir + '/scans.log';
    let logMsg = 'state.exposures after=' + JSON.stringify(state.exposures) + '\n\n';
    fs.appendFileSync(logPath, logMsg, { flag: 'a' });
  } catch (e) {
    console.error('Failed to write scan log: ' + e.message);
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

// Summary endpoint (Stage 1)
app.get('/summary', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  // Get latest scans for each deployment
  const deployments = state.deployments.map(d => {
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === d.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    const packages = lastScan ? lastScan.packages : [];
    
    // Count exposures for this deployment
    const exposures = state.exposures
      .filter(e => e.deployment_id === d.deployment_id)
      .sort((a, b) => b.opened_day - a.opened_day);
    
    // Calculate risk per the spec:
    // weight = criticality × severity × (10 if exploited_day ≤ day else 1) × (5 if day > fix_by else 1)
    const day = state.highestDay;
    const risk = exposures.reduce((sum, e) => {
      const exploitedMult = (e.exploited !== true || e.exploited_day === null || e.exploited_day > day) ? 1 : 10;
      const overdueMult = (day <= e.fix_by) ? 1 : 5;
      return sum + d.criticality * e.severity * exploitedMult * overdueMult;
    }, 0);
    
    return {
      deployment_id: d.deployment_id,
      team_id: d.team_id,
      criticality: d.criticality,
      windows: d.windows,
      packages: packages.map(p => ({ package: p.package, version: p.version })),
      last_scan_day: lastScan ? lastScan.day : null,
      exposures: exposures.length,
      risk: risk
    };
  });
  
  // Count total advisories
  const totalAdvisories = state.advisories.length;
  const exploitedAdvisories = state.advisories.filter(a => a.exploited_day !== null).length;
  
  // Count total exposures (by advisory)
  const totalExposures = state.exposures.length;
  const exploitedExposures = state.exposures.filter(e => e.exploited_day !== null).length;
  
  res.status(200).json({
    summary: {
      total_advisories: totalAdvisories,
      exploited_advisories: exploitedAdvisories,
      total_exposures: totalExposures,
      exploited_exposures: exploitedExposures
    },
    deployments: deployments,
    risk: deployments.reduce((sum, d) => sum + d.risk, 0)
  });
});

// Exposures endpoint with ecosystem filter (Stage 1/2)
app.get('/exposures', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const { ecosystem } = req.query;
  
  let exposures = state.exposures;
  
  if (ecosystem && ecosystem !== 'all') {
    exposures = exposures.filter(e => e.ecosystem === ecosystem);
  }
  
  // Stage 1: has_more field
  res.status(200).json({ exposures: exposures, has_more: false });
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
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  // Stage 1: support slots parameter
  // Stage 2: support upgrades parameter
  // Both are accepted together
  
  const upgrades = [];
  let totalSlots = 0;
  const ecosystemSlots = {};
  
  console.log("PLAN INPUT: day=" + body.day + " slots=" + JSON.stringify(body.slots) + " upgrades=" + JSON.stringify(body.upgrades || []));
  
  // Write to file for debugging - try both /app and /tmp
  const fs = require('fs');
  const path = require('path');
  const logDir = '/app/logs';
  const logPath = path.join(logDir, 'auto-plan.log');
  const logPath2 = '/tmp/logs/auto-plan.log';
  
  // Create log directory
  try {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
  } catch (e) {
    try {
      const dir2 = '/tmp/logs';
      if (!fs.existsSync(dir2)) {
        fs.mkdirSync(dir2, { recursive: true });
      }
    } catch (e2) {
      // Silently fail
    }
  }
  
  let logMsg = 'PLAN INPUT: day=' + body.day + ' slots=' + JSON.stringify(body.slots) + ' upgrades=' + JSON.stringify(body.upgrades || []) + '\\n';
  logMsg += 'AUTOPLAN: day=' + body.day + ' state.highestDay=' + state.highestDay;
  logMsg += ' deployments=' + state.deployments.length;
  logMsg += ' scans=' + state.scans.length;
  logMsg += ' advisories=' + state.advisories.length + '\\n';
  
  for (let i = 0; i < state.scans.length; i++) {
    logMsg += 'AUTOPLAN: scan#' + i + ' ' + JSON.stringify(state.scans[i]) + '\\n';
  }
  
  try {
    fs.writeFileSync(logPath, logMsg, { flag: 'a' });
    console.log('Wrote to ' + logPath);
  } catch (e) {
    try {
      fs.writeFileSync(logPath2, logMsg, { flag: 'a' });
      console.log('Wrote to ' + logPath2);
    } catch (e2) {
      // Silently fail
    }
  }
  
  console.log("DEBUG: plan processing continues...");
  
  // Log to file
  try {
    const fs = require('fs');
    const path = require('path');
    const logDir = '/app/logs';
    const logPath = path.join(logDir, 'auto-plan.log');
    const logPath2 = '/tmp/logs/auto-plan.log';
    
    // Create log directory if needed
    try {
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }
    } catch (e) {
      try {
        const dir2 = '/tmp/logs';
        if (!fs.existsSync(dir2)) {
          fs.mkdirSync(dir2, { recursive: true });
        }
      } catch (e2) {
        // Silently fail
      }
    }
    
    let logMsg = 'PLAN INPUT: day=' + body.day + ' slots=' + JSON.stringify(body.slots) + ' upgrades=' + JSON.stringify(body.upgrades || []) + '\\n';
    logMsg += 'AUTOPLAN: day=' + body.day + ' state.highestDay=' + state.highestDay;
    logMsg += ' deployments=' + state.deployments.length;
    logMsg += ' scans=' + state.scans.length;
    logMsg += ' advisories=' + state.advisories.length + '\\n';
    
    for (let i = 0; i < state.scans.length; i++) {
      logMsg += 'AUTOPLAN: scan#' + i + ' ' + JSON.stringify(state.scans[i]) + '\\n';
    }
    
    fs.appendFileSync(logPath, logMsg, { flag: 'a' });
    console.log('Wrote to ' + logPath);
  } catch (e) {
    console.error('Failed to write log: ' + e.message);
  }
  
  // Handle upgrades from request (Stage 2)
  for (const upgrade of body.upgrades || []) {
    const eco = upgrade.ecosystem || 'plain';
    upgrades.push({ ecosystem: eco, package: upgrade.package, version: upgrade.version });
    
    // Plan upgrades to same version in same ecosystem share a slot
    const key = eco + ':' + upgrade.version;
    if (!ecosystemSlots[key]) {
      ecosystemSlots[key] = true;
      totalSlots += 1;
    }
  }
  
  // Stage 1: if no upgrades but slots specified, auto-plan upgrades to close advisories
  const noExplicitUpgrades = (body.upgrades === undefined || body.upgrades === null || (Array.isArray(body.upgrades) && body.upgrades.length === 0));
  const hasSlots = (body.slots !== undefined && body.slots !== null && body.slots > 0);
  const autoPlanLog = JSON.stringify({day: body.day, slots: body.slots, hasSlots, noExplicitUpgrades});
  console.log("PLAN CHECK: hasSlots=" + hasSlots + " noExplicitUpgrades=" + noExplicitUpgrades + " upgrades.length=" + upgrades.length);
  
  // Log to file
  try {
    fs.appendFileSync(logPath, 
      'PLAN CHECK: hasSlots=' + hasSlots + ' noExplicitUpgrades=' + noExplicitUpgrades + ' upgrades.length=' + upgrades.length + '\\n');
    if (hasSlots && noExplicitUpgrades && upgrades.length === 0) {
      fs.appendFileSync(logPath, 
        'AUTOPLAN: day=' + body.day + ' ' + autoPlanLog + '\\n');
    }
  } catch (e) {
    try {
      console.error('Failed to write log: ' + e.message);
    } catch (e2) {
      // Silently fail
    }
  }
  
  if (hasSlots && noExplicitUpgrades && upgrades.length === 0) {
    // Auto-plan: DEBUG - add debug output
    console.log("AUTOPLAN: day=" + body.day + " state.highestDay=" + state.highestDay);
    console.log("AUTOPLAN: deployments=" + state.deployments.length);
    console.log("AUTOPLAN: scans=" + state.scans.length);
    console.log("AUTOPLAN: advisories=" + state.advisories.length);
    console.log("AUTOPLAN: yanks=" + (state.yanks ? state.yanks.length : 0));
    console.log("AUTOPLAN: freezes=" + (state.freezes ? state.freezes.length : 0));
    
    // Log all scans
    for (let i = 0; i < state.scans.length; i++) {
      console.log("AUTOPLAN: scan#" + i + " " + JSON.stringify(state.scans[i]));
    }
    
    // Auto-plan: Find deployments that can be upgraded to close advisories
    const deploymentDone = {};
    
    // Get latest versions for each deployment from scans
    const deploymentVersions = {};
    for (const scan of state.scans) {
      if (!deploymentVersions[scan.deployment_id]) {
        deploymentVersions[scan.deployment_id] = {};
      }
      for (const pkg of (scan.packages || [])) {
        const pkgKey = pkg.ecosystem + '/' + pkg.package;
        deploymentVersions[scan.deployment_id][pkgKey] = {
          ecosystem: pkg.ecosystem || 'plain',
          package: pkg.package,
          version: pkg.version
        };
      }
    }
    console.log("AUTOPLAN: deploymentVersions=" + JSON.stringify(deploymentVersions));
    
    // Check if d3 exists in deploymentVersions
    if (deploymentVersions["d3"]) {
      console.log("AUTOPLAN: d3 versions=" + JSON.stringify(deploymentVersions["d3"]));
      if (deploymentVersions["d3"]["wren/libz"]) {
        console.log("AUTOPLAN: d3 wren/libz=" + JSON.stringify(deploymentVersions["d3"]["wren/libz"]));
      }
    }
    
    // For each advisory, find deployments that run the exposed version
    for (const advisory of state.advisories) {
      console.log("AUTOPLAN: checking advisory=" + JSON.stringify(advisory));
      
      for (const dep of state.deployments) {
        const deploymentId = dep.deployment_id;
        
        // Skip if deployment is frozen on this day
        if (state.freezes && state.freezes.some(f => 
            f.deployment_id === deploymentId && 
            f.from <= body.day && body.day <= f.until)) {
          continue;
        }
        
        // Skip if deployment is outside its windows on this day
        const dayOfWeek = body.day % 7;
        if (!dep.windows || !dep.windows.includes(dayOfWeek)) {
          continue;
        }
        
        // Skip if already upgraded
        if (deploymentDone[deploymentId]) continue;
        
        // Get the deployment's current versions
        const depVersions = deploymentVersions[deploymentId] || {};
        const pkgKey = advisory.ecosystem + '/' + advisory.package;
        
        console.log("AUTOPLAN: deployment=" + deploymentId + " pkgKey=" + pkgKey + " depVersions=" + JSON.stringify(depVersions));
        
        if (depVersions[pkgKey]) {
          const depVersion = depVersions[pkgKey].version;
          const eco = advisory.ecosystem;
          const pkg = advisory.package;
          
          // Find a fixed version that's newer than deployment version
          // and not yanked
          if (advisory.ranges && advisory.ranges[0] && advisory.ranges[0].fixed) {
            const fixedVersion = advisory.ranges[0].fixed;
            
            // Find all releases for this eco+pkg that are >= fixed and not yanked
            // Sort by version (descending), pick the highest
            const availableVersions = state.releases
              .filter(r => r.ecosystem === eco && r.package === pkg)
              .map(r => r.version)
              .filter(v => {
                try {
                  // Version must be >= fixed
                  const cmp = compareVersions(eco, v, fixedVersion);
                  if (cmp < 0) return false;
                } catch (e) {
                  return false;
                }
                
                // Version must not be yanked
                const isYanked = state.yanks && state.yanks.some(y => 
                  y.ecosystem === eco && y.package === pkg && y.version === v
                );
                return !isYanked;
              });
            
            if (availableVersions.length === 0) {
              console.log("AUTOPLAN: no available versions for " + eco + "/" + pkg);
              continue;
            }
            
            // Sort descending and pick the highest
            availableVersions.sort((a, b) => compareVersions(eco, b, a));
            const upgradeVersion = availableVersions[0];
            
            try {
              const cmp = compareVersions(eco, depVersion, upgradeVersion);
              console.log("AUTOPLAN: compare " + eco + " " + depVersion + " vs " + upgradeVersion + " = " + cmp);
              if (cmp >= 0) {
                console.log("AUTOPLAN: skip - already at or newer");
                continue;
              }
            } catch (e) {
              console.log("AUTOPLAN: version comparison error: " + e.message);
              continue;
            }
            
            // Add upgrade - share slot if same eco+version
            const key = eco + ':' + upgradeVersion;
            if (!ecosystemSlots[key]) {
              ecosystemSlots[key] = true;
              totalSlots += 1;
            }
            upgrades.push({ deployment_id: deploymentId, ecosystem: eco, package: pkg, version: upgradeVersion });
            console.log("AUTOPLAN: adding upgrade for " + deploymentId + ": " + eco + "/" + pkg + "@" + upgradeVersion);
            deploymentDone[deploymentId] = true;
          } else {
            console.log("AUTOPLAN: no fixed version in advisory range");
          }
        } else {
          console.log("AUTOPLAN: deployment " + deploymentId + " doesn't have " + pkgKey);
        }
      }
    }
  }
  
  const plan = { day: body.day, slots: body.slots, upgrades: upgrades };
  console.log("PLAN RET: day=" + body.day + " slots=" + body.slots + " upgrades=" + upgrades.length + " " + JSON.stringify(upgrades));
  
  // Log to file
  try {
    fs.appendFileSync(logPath, 
      'PLAN RET: day=' + body.day + ' slots=' + body.slots + ' upgrades=' + upgrades.length + ' ' + JSON.stringify(upgrades) + '\\n');
  } catch (e) {
    try {
      console.error('Failed to write log: ' + e.message);
    } catch (e2) {
      // Silently fail
    }
  }
  
  state.plans.push(plan);
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(201).json({ plan: plan });
});

// Dashboard endpoint
app.get('/dashboard', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  // Get latest scans for each deployment
  const deployments = state.deployments.map(d => {
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === d.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    const packages = lastScan ? lastScan.packages : [];
    
    // Count exposures for this deployment
    const exposures = state.exposures
      .filter(e => e.deployment_id === d.deployment_id)
      .sort((a, b) => b.opened_day - a.opened_day);
    
    // Count yanked releases for this deployment
    const yanked = state.yanks.filter(y => {
      // Check if any package in the latest scan matches the yank
      return packages.some(p => 
        p.package === y.package && 
        compareVersions(p.ecosystem || 'plain', p.version, y.version) === 0
      );
    });
    
    return {
      deployment_id: d.deployment_id,
      team_id: d.team_id,
      criticality: d.criticality,
      windows: d.windows,
      packages: packages.map(p => ({ 
        package: p.package, 
        version: p.version,
        ecosystem: p.ecosystem || 'plain'
      })),
      last_scan_day: lastScan ? lastScan.day : null,
      exposures: exposures.map(e => ({
        advisory_id: e.advisory_id,
        ecosystem: e.ecosystem,
        package: e.package,
        version: e.version,
        opened_day: e.opened_day,
        fixed_day: e.fixed_day,
        severity: e.severity,
        likelihood: e.likelihood,
        exploited_day: e.exploited_day
      })),
      yanked: yanked.map(y => ({
        ecosystem: y.ecosystem,
        package: y.package,
        version: y.version,
        day: y.day
      }))
    };
  });
  
  // Count total advisories
  const totalAdvisories = state.advisories.length;
  const exploitedAdvisories = state.advisories.filter(a => a.exploited_day !== null).length;
  
  // Count total exposures (by advisory)
  const totalExposures = state.exposures.length;
  const exploitedExposures = state.exposures.filter(e => e.exploited_day !== null).length;
  
  res.status(200).json({
    summary: {
      total_advisories: totalAdvisories,
      exploited_advisories: exploitedAdvisories,
      total_exposures: totalExposures,
      exploited_exposures: exploitedExposures
    },
    deployments: deployments
  });
});

// Start server
app.listen(8080, () => {
  console.log('Exposure service running on port 8080');
});
