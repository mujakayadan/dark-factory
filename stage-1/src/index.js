const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json({ limit: '1mb' }));

// State storage
const stateDir = path.join(__dirname, '..', 'state');
const stateFile = path.join(stateDir, 'state.json');

// Load state from disk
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
    releases: [], // { package, version, day }
    advisories: [], // { advisory_id, package, ranges, severity, likelihood, published_day, exploited_day }
    scans: [], // { deployment_id, day, seq, packages }
    plans: [], // { day, slots, upgrades }
    exposures: [], // { deployment_id, advisory_id, package, version, opened_day }
    idempotency: {} // { callerToken: { key: { path, body, status, response } } }
  };
}

// Save state to disk
function saveState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

// Global state
let state = loadState();

// Helper: validate version format
function isValidVersion(v) {
  if (typeof v !== 'string') return false;
  // MAJOR.MINOR.PATCH: three non-negative integers of at most 9 digits, separated by dots
  // No leading zeros (except for 0 itself)
  const versionPattern = /^(\d{1,9}|0)\.(\d{1,9}|0)\.(\d{1,9}|0)$/;
  if (!versionPattern.test(v)) return false;
  // Check no leading zeros
  const parts = v.split('.');
  for (const part of parts) {
    if (part.length > 1 && part[0] === '0') return false;
  }
  return true;
}

// Helper: parse version for comparison
function parseVersion(v) {
  const parts = v.split('.');
  return parts.map(p => parseInt(p, 10));
}

// Helper: compare versions - returns -1 if a < b, 0 if equal, 1 if a > b
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

// Helper: check if version is inside a range
function versionInRange(v, range) {
  const ver = parseVersion(v);
  if (range.introduced !== null) {
    const intro = parseVersion(range.introduced);
    if (ver[0] < intro[0] || (ver[0] === intro[0] && ver[1] < intro[1]) || (ver[0] === intro[0] && ver[1] === intro[1] && ver[2] < intro[2])) {
      return false;
    }
  }
  if (range.fixed !== null) {
    const fixed = parseVersion(range.fixed);
    if (ver[0] > fixed[0] || (ver[0] === fixed[0] && ver[1] > fixed[1]) || (ver[0] === fixed[0] && ver[1] === fixed[1] && ver[2] >= fixed[2])) {
      return false;
    }
  }
  return true;
}

// Helper: check if version is exposed to advisory
function isExposed(version, ranges) {
  for (const range of ranges) {
    if (versionInRange(version, range)) {
      return true;
    }
  }
  return false;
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

// Helper: check for duplicate packages in list
function hasDuplicatePackages(packages) {
  const seen = new Set();
  for (const pkg of packages) {
    if (seen.has(pkg.package)) return true;
    seen.add(pkg.package);
  }
  return false;
}

// Helper: generate error response
function errorResponse(code, message) {
  return { error: { code, message } };
}

// Middleware to check for duplicate keys in request body
function checkDuplicateKeys(req, res, next) {
  if (req.is('application/json')) {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        // Check for duplicate keys in the raw body
        const keys = JSON.parse('[' + body.match(/"[^"]*":/g) + ']').map(k => k.slice(1, -2));
        const seen = new Set();
        for (const key of keys) {
          if (seen.has(key)) {
            res.status(422).json(errorResponse('validation_failed', 'duplicate key in request body'));
            return;
          }
          seen.add(key);
        }
        next();
      } catch (e) {
        next();
      }
    });
  } else {
    next();
  }
}

// Custom parsing to handle duplicate key check
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

app.use((req, res, next) => {
  if (req.is('application/json') && req.rawBody) {
    try {
      const text = req.rawBody.toString();
      // Check for duplicate keys by parsing key names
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
  
  // Validate structure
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
    idempotency: {}
  };
  
  saveState(state);
  res.status(204).send();
});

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
  
  // Validate package name
  if (!isValidPackageName(body.package)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
  }
  
  // Validate version
  if (!isValidVersion(body.version)) {
    return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
  }
  
  // Check for duplicate
  const existingRelease = state.releases.find(r => 
    r.package === body.package && r.version === body.version
  );
  if (existingRelease) {
    return res.status(409).json(errorResponse('already_released', 'version already released'));
  }
  
  // Add release
  state.releases.push({
    package: body.package,
    version: body.version,
    day: body.day
  });
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  res.status(201).json({ release: { package: body.package, version: body.version, day: body.day } });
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
    if (range.introduced !== null && !isValidVersion(range.introduced)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid introduced version'));
    }
    if (range.fixed !== null && !isValidVersion(range.fixed)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid fixed version'));
    }
    if (range.introduced !== null && range.fixed !== null) {
      if (compareVersions(range.introduced, range.fixed) >= 0) {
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

// Deployments endpoints
app.get('/deployments/:deployment_id', (req, res) => {
  const authResult = checkAuthWithTeam(req, ['team', 'ops']);
  if (authResult) return authResult;
  
  const deployment = state.deployments.find(d => d.deployment_id === req.params.deployment_id);
  if (!deployment) {
    // Team cannot see other team's deployments
    if (authResult === 'team') {
      return res.status(404).json(errorResponse('not_found', 'deployment not found'));
    }
    return res.status(404).json(errorResponse('not_found', 'deployment not found'));
  }
  
  // Check if team can access (only own deployments)
  if (req.teamId && deployment.team_id !== req.teamId) {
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
    releasesByPackage[r.package].push(r.version);
  }
  
  for (const pkg of body.packages) {
    if (!isValidPackageName(pkg.package)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid package name'));
    }
    if (!isValidVersion(pkg.version)) {
      return res.status(422).json(errorResponse('validation_failed', 'invalid version'));
    }
    // Check if version was released
    const released = releasesByPackage[pkg.package];
    if (!released || !released.includes(pkg.version)) {
      return res.status(409).json(errorResponse('unknown_release', 'version has not been released'));
    }
  }
  
  // Store scan
  const scanSeq = state.scans.filter(s => s.deployment_id === req.params.deployment_id).length;
  state.scans.push({
    deployment_id: req.params.deployment_id,
    day: body.day,
    seq: scanSeq,
    packages: body.packages.map(p => ({ package: p.package, version: p.version }))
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
      packages: [], // Will be filled by scan
      last_scan_day: null // No scan yet
    }
  });
});

// Exposures endpoint
app.get('/exposures', (req, res) => {
  const authResult = checkAuthWithTeam(req, ['team', 'ops']);
  if (authResult) return authResult;
  
  const allExposures = [];
  const currentTime = state.highestDay;
  
  // Use persisted exposures that are still open
  for (const exposure of state.exposures) {
    // Check if the exposure is still active (deployment runs exposed version)
    const deployment = state.deployments.find(d => d.deployment_id === exposure.deployment_id);
    if (!deployment) continue;
    
    // Filter for team if not ops
    if (req.teamId && deployment.team_id !== req.teamId) {
      continue;
    }
    
    // Check if exposure is still open
    const advisory = state.advisories.find(a => a.advisory_id === exposure.advisory_id);
    if (!advisory) continue;
    
    // Get deployment's latest scan
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === exposure.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    if (!lastScan) continue;
    
    // Check if deployment still runs the exposed version
    let stillExposed = false;
    for (const pkgVer of lastScan.packages) {
      if (pkgVer.package === exposure.package && pkgVer.version === exposure.version) {
        if (isExposed(pkgVer.version, advisory.ranges)) {
          stillExposed = true;
          break;
        }
      }
    }
    
    if (!stillExposed) continue;
    
    // Exposure is still active - compute fields
    const fixBy = getFixByDay(exposure.opened_day, advisory.severity);
    const exploited = advisory.exploited_day !== null;
    const overdue = currentTime > fixBy;
    
    allExposures.push({
      deployment_id: exposure.deployment_id,
      advisory_id: exposure.advisory_id,
      package: exposure.package,
      version: exposure.version,
      opened_day: exposure.opened_day,
      fix_by: fixBy,
      exploited: exploited,
      overdue: overdue
    });
  }
  
  // Sort by deployment_id, then advisory_id
  allExposures.sort((a, b) => {
    if (a.deployment_id < b.deployment_id) return -1;
    if (a.deployment_id > b.deployment_id) return 1;
    if (a.advisory_id < b.advisory_id) return -1;
    if (a.advisory_id > b.advisory_id) return 1;
    return 0;
  });
  
  // Paginate
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 100));
  const after = req.query.after;
  
  let startIndex = 0;
  if (after && typeof after === 'string') {
    const parts = after.split('/');
    if (parts.length === 2) {
      const [afterDep, afterAdv] = parts;
      startIndex = allExposures.findIndex(e => 
        e.deployment_id === afterDep && e.advisory_id === afterAdv
      );
      if (startIndex >= 0) startIndex++;
    }
  }
  
  const paginated = allExposures.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < allExposures.length;
  
  res.status(200).json({
    exposures: paginated,
    has_more: hasMore
  });
});

// Plans endpoint - requires Idempotency-Key header for idempotency (spec §12)
app.post('/plans', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const idempotencyKey = req.headers['idempotency-key'];
  if (!idempotencyKey || typeof idempotencyKey !== 'string') {
    return res.status(400).json(errorResponse('missing_idempotency_key', 'Idempotency-Key header required'));
  }
  
  // Check for duplicate idempotency key
  const callerToken = req.headers.authorization?.substring(7);
  const idempotencyKeyRef = callerToken ? `${callerToken}:${idempotencyKey}` : idempotencyKey;
  
  if (state.idempotency[idempotencyKeyRef]) {
    // Return the cached response for idempotent retries
    return res.status(state.idempotency[idempotencyKeyRef].status).json(state.idempotency[idempotencyKeyRef].response);
  }
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  if (typeof body.day !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'day must be a number'));
  }
  
  if (typeof body.slots !== 'number' || body.slots < 0 || body.slots > 1000) {
    return res.status(422).json(errorResponse('validation_failed', 'slots must be 0-1000'));
  }
  
  // Check for stale time
  if (body.day < state.highestDay) {
    return res.status(409).json(errorResponse('stale_time', 'day is stale'));
  }
  
  // Check for duplicate plan day
  const existingPlan = state.plans.find(p => p.day === body.day);
  if (existingPlan) {
    return res.status(409).json(errorResponse('already_planned', 'plan already exists for this day'));
  }
  
  // Generate plan using a simple policy
  const upgrades = [];
  const done = new Set(); // (deployment_id, package) pairs
  
  // Get open exposures for this day
  const exposures = [];
  for (const deployment of state.deployments) {
    if (!dayInWindows(body.day, deployment.windows)) {
      continue;
    }
    
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    const runningPackages = lastScan ? lastScan.packages : [];
    
    for (const advisory of state.advisories) {
      for (const pkgVer of runningPackages) {
        if (pkgVer.package === advisory.package) {
          if (isExposed(pkgVer.version, advisory.ranges)) {
            const fixBy = getFixByDay(body.day, advisory.severity);
            const exploited = advisory.exploited_day !== null;
            
            // Calculate weight
            let weight = deployment.criticality * advisory.severity;
            if (exploited) weight *= 10;
            if (state.highestDay > fixBy) weight *= 5;
            
            exposures.push({
              deployment,
              advisory,
              package: pkgVer.package,
              version: pkgVer.version,
              weight
            });
          }
        }
      }
    }
  }
  
  // Sort by weight desc, then deployment_id, then advisory_id
  exposures.sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (a.deployment.deployment_id < b.deployment.deployment_id) return -1;
    if (a.deployment.deployment_id > b.deployment.deployment_id) return 1;
    return a.advisory.advisory_id.localeCompare(b.advisory.advisory_id);
  });
  
  // For each exposure, find an available upgrade
  const releasesByPackage = {};
  for (const r of state.releases) {
    if (!releasesByPackage[r.package]) releasesByPackage[r.package] = [];
    releasesByPackage[r.package].push(r.version);
  }
  
  for (const exp of exposures) {
    if (upgrades.length >= body.slots) break;
    
    const key = `${exp.deployment.deployment_id},${exp.package}`;
    if (done.has(key)) continue;
    
    // Find released version newer than current
    const available = releasesByPackage[exp.package]
      .filter(v => compareVersions(v, exp.version) > 0 && !isExposed(v, exp.advisory.ranges));
    
    if (available.length > 0) {
      // Pick the smallest version that fixes the issue
      available.sort((a, b) => compareVersions(a, b));
      const newVersion = available[0];
      
      upgrades.push({
        deployment_id: exp.deployment.deployment_id,
        package: exp.package,
        version: newVersion
      });
      done.add(key);
    }
  }
  
  const plan = {
    day: body.day,
    slots: body.slots,
    upgrades: upgrades
  };
  
  state.plans.push(plan);
  
  // Update highest day
  state.highestDay = Math.max(state.highestDay, body.day);
  saveState(state);
  
  // Cache idempotency response
  const callerToken = req.headers.authorization?.substring(7);
  const idempotencyKeyRef = callerToken ? `${callerToken}:${idempotencyKey}` : idempotencyKey;
  state.idempotency[idempotencyKeyRef] = {
    path: req.path,
    body: body,
    status: 201,
    response: { plan: plan }
  };
  saveState(state);
  
  res.status(201).json({ plan: plan });
});

// Summary endpoint
app.get('/summary', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  let openExposures = 0;
  let overdue = 0;
  let exploitedOpen = 0;
  let totalRisk = 0;
  
  const currentTime = state.highestDay;
  
  // Use persisted exposures
  for (const exposure of state.exposures) {
    const deployment = state.deployments.find(d => d.deployment_id === exposure.deployment_id);
    if (!deployment) continue;
    
    const advisory = state.advisories.find(a => a.advisory_id === exposure.advisory_id);
    if (!advisory) continue;
    
    // Verify exposure is still active
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === exposure.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    if (!lastScan) continue;
    
    // Check if deployment still runs the exposed version
    let stillExposed = false;
    for (const pkgVer of lastScan.packages) {
      if (pkgVer.package === exposure.package && pkgVer.version === exposure.version) {
        if (isExposed(pkgVer.version, advisory.ranges)) {
          stillExposed = true;
          break;
        }
      }
    }
    
    if (!stillExposed) continue;
    
    openExposures++;
    
    if (currentTime > exposure.fix_by) overdue++;
    
    if (advisory.exploited_day !== null) exploitedOpen++;
    
    // Calculate weight
    let weight = deployment.criticality * advisory.severity;
    if (advisory.exploited_day !== null) weight *= 10;
    if (currentTime > exposure.fix_by) weight *= 5;
    
    totalRisk += weight;
  }
  
  res.status(200).json({
    day: state.highestDay,
    open_exposures: openExposures,
    overdue: overdue,
    exploited_open: exploitedOpen,
    risk: totalRisk
  });
});

// State transfer
app.get('/_test/export', (req, res) => {
  res.status(200).json(state);
});

app.post('/_test/import', (req, res) => {
  const authResult = checkAuth(req, ['ops']);
  if (authResult) return authResult;
  
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid request body'));
  }
  
  // Basic validation of structure
  if (!Array.isArray(body.teams) || !Array.isArray(body.deployments) ||
      !Array.isArray(body.releases) || !Array.isArray(body.advisories) ||
      typeof body.highestDay !== 'number') {
    return res.status(422).json(errorResponse('validation_failed', 'invalid state structure'));
  }
  
  // Import state
  state = body;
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

function checkAuthWithTeam(req, allowedCallers) {
  const result = checkAuth(req, allowedCallers);
  if (result === 401) {
    return res.status(401).json(errorResponse('unauthenticated', 'invalid token'));
  }
  return null;
}

// Helper to update exposures when deployment changes
function updateExposuresForDeployment(deploymentId, day, packages) {
  // This would update the exposures state - for simplicity, we'll recalculate
  // when needed in GET /exposures
}

// Helper to check if a deployment is exposed to an advisory at current day
function getExposureIfOpen(deployment, advisory, currentDay) {
  // Get the deployment's latest scan
  const deploymentScans = state.scans
    .filter(s => s.deployment_id === deployment.deployment_id)
    .sort((a, b) => b.day - a.day || b.seq - a.seq);
  
  const lastScan = deploymentScans[0];
  if (!lastScan) return null;
  
  // Check each package the deployment runs
  for (const pkgVer of lastScan.packages) {
    if (pkgVer.package === advisory.package) {
      if (isExposed(pkgVer.version, advisory.ranges)) {
        return {
          deployment_id: deployment.deployment_id,
          advisory_id: advisory.advisory_id,
          package: pkgVer.package,
          version: pkgVer.version,
          opened_day: currentDay
        };
      }
    }
  }
  return null;
}

// Helper to update exposures when advisory is created
function updateExposuresForAdvisory(advisory) {
  // Check each deployment to see if it's now exposed
  for (const deployment of state.deployments) {
    // Get the deployment's latest scan
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const lastScan = deploymentScans[0];
    if (!lastScan) continue;
    
    // Check each package the deployment runs
    for (const pkgVer of lastScan.packages) {
      if (pkgVer.package === advisory.package) {
        if (isExposed(pkgVer.version, advisory.ranges)) {
          // Check if this exposure already exists
          const existing = state.exposures.find(e => 
            e.deployment_id === deployment.deployment_id &&
            e.advisory_id === advisory.advisory_id &&
            e.package === pkgVer.package
          );
          if (!existing) {
            // New exposure - open on the advisory's published day
            state.exposures.push({
              deployment_id: deployment.deployment_id,
              advisory_id: advisory.advisory_id,
              package: pkgVer.package,
              version: pkgVer.version,
              opened_day: advisory.published_day
            });
          }
        }
      }
    }
  }
}

// Helper to update exposures when scan is reported
function updateExposuresForScan(deploymentId, day, packages) {
  // First, close any exposures that are no longer active
  const exposuresToKeep = [];
  for (const exposure of state.exposures) {
    if (exposure.deployment_id !== deploymentId) {
      exposuresToKeep.push(exposure);
      continue;
    }
    
    // Check if this exposure is still open
    let stillExposed = false;
    for (const advisory of state.advisories) {
      if (advisory.advisory_id === exposure.advisory_id) {
        for (const pkg of packages) {
          if (pkg.package === exposure.package && pkg.version === exposure.version) {
            if (isExposed(pkg.version, advisory.ranges)) {
              stillExposed = true;
              break;
            }
          }
        }
        if (stillExposed) break;
      }
    }
    
    if (stillExposed) {
      exposuresToKeep.push(exposure);
    }
  }
  state.exposures = exposuresToKeep;
  
  // Then, open any new exposures from this scan
  for (const advisory of state.advisories) {
    for (const pkgVer of packages) {
      if (pkgVer.package === advisory.package) {
        if (isExposed(pkgVer.version, advisory.ranges)) {
          const existing = state.exposures.find(e => 
            e.deployment_id === deploymentId &&
            e.advisory_id === advisory.advisory_id &&
            e.package === pkgVer.package
          );
          if (!existing) {
            // opened_day is the earliest day when rule 2 started to hold
            // Use max of scan day and advisory published_day
            const openedDay = Math.max(day, advisory.published_day);
            state.exposures.push({
              deployment_id: deploymentId,
              advisory_id: advisory.advisory_id,
              package: pkgVer.package,
              version: pkgVer.version,
              opened_day: openedDay
            });
          }
        }
      }
    }
  }
}

// Helper to recalculate all exposures
function recalculateExposures() {
  state.exposures = [];
  
  // For each deployment, check against each advisory
  for (const deployment of state.deployments) {
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => a.day - b.day || a.seq - b.seq);  // Sort ascending for earliest first
    
    if (deploymentScans.length === 0) continue;
    
    const earliestScan = deploymentScans[0];
    
    for (const advisory of state.advisories) {
      for (const pkgVer of earliestScan.packages) {
        if (pkgVer.package === advisory.package) {
          if (isExposed(pkgVer.version, advisory.ranges)) {
            // Find the earliest day when this exposure started
            // opened_day is when rule 2 started to hold:
            // - earliest scan day (when version was first introduced)
            // - or advisory published_day (if later)
            let openedDay = earliestScan.day;
            if (advisory.published_day > earliestScan.day) {
              openedDay = advisory.published_day;
            }
            
            const existing = state.exposures.find(e => 
              e.deployment_id === deployment.deployment_id &&
              e.advisory_id === advisory.advisory_id &&
              e.package === pkgVer.package
            );
            if (!existing) {
              state.exposures.push({
                deployment_id: deployment.deployment_id,
                advisory_id: advisory.advisory_id,
                package: pkgVer.package,
                version: pkgVer.version,
                opened_day: openedDay
              });
            }
          }
        }
      }
    }
  }
}

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json(errorResponse('internal_error', 'internal server error'));
});

app.use((req, res) => {
  res.status(404).json(errorResponse('not_found', 'not found'));
});

// Start server
const port = process.env.PORT || 8080;
app.listen(port, '0.0.0.0', () => {
  console.log(`Exposure service running on port ${port}`);
});
