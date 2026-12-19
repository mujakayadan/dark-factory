/**
 * Exposure Service - Stage 1 Implementation
 * Full API with all required endpoints
 */

const express = require('express');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '1mb' }));

const PORT = process.env.PORT || 8080;
const STATE_FILE = process.env.STATE_FILE || '/app/state.json';

// In-memory state
let state = {
  highestDay: 0,
  teams: [],
  deployments: [],
  feedToken: null,
  scannerToken: null,
  opsToken: null,
  releases: [],
  advisories: [],
  scans: [],
  plans: [],
  yanks: [],
  freezes: [],
  acceptances: []
};

// Idempotency store
const idempotencyStore = new Map();

// Token to role mapping
const tokenToRole = new Map();

// Version comparison (plain format)
function compareVersions(v1, v2) {
  const p1 = v1.split('.').map(Number);
  const p2 = v2.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (p1[i] < p2[i]) return -1;
    if (p1[i] > p2[i]) return 1;
  }
  return 0;
}

// Version in ranges check
function versionInRanges(version, ranges) {
  for (const range of ranges) {
    const intro = range.introduced;
    const fixed = range.fixed;
    
    if (intro !== null && compareVersions(version, intro) < 0) continue;
    if (fixed !== null && compareVersions(version, fixed) >= 0) continue;
    
    return true;
  }
  return false;
}

// In windows check
function inWindows(deployment, day) {
  return deployment.windows.includes(day % 7);
}

// Fix-by day calculation
function getFixByDay(openedDay, severity) {
  if (severity >= 90) return openedDay + 7;
  if (severity >= 70) return openedDay + 30;
  if (severity >= 40) return openedDay + 90;
  return openedDay + 180;
}

// Validate version
function isValidVersion(version) {
  if (typeof version !== 'string') return false;
  const parts = version.split('.');
  if (parts.length !== 3) return false;
  for (const part of parts) {
    if (part === '') return false;
    if (part.length > 9) return false;
    if (part.length > 1 && part[0] === '0') return false;
    if (!/^\d+$/.test(part)) return false;
  }
  return true;
}

// Idempotency key hash
function getKeyHash(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

// Load state
async function loadState() {
  try {
    const fs = require('fs');
    const data = fs.readFileSync(STATE_FILE, 'utf8');
    state = JSON.parse(data);
    
    for (const team of state.teams) {
      tokenToRole.set(team.token, { type: 'team', team_id: team.team_id });
    }
    if (state.feedToken) tokenToRole.set(state.feedToken, { type: 'feed' });
    if (state.scannerToken) tokenToRole.set(state.scannerToken, { type: 'scanner' });
    if (state.opsToken) tokenToRole.set(state.opsToken, { type: 'ops' });
    
    // Rebuild idempotency store from saved state
    if (state.idempotency) {
      for (const [key, value] of Object.entries(state.idempotency)) {
        idempotencyStore.set(key, value);
      }
    }
    
    console.log('Loaded state');
  } catch (err) {
    console.log('No state found');
  }
}

// Save state
async function saveState() {
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    const fs = require('fs');
    const saveState = { ...state, idempotency: Object.fromEntries(idempotencyStore) };
    fs.writeFileSync(STATE_FILE, JSON.stringify(saveState, null, 2), 'utf8');
  }
}

// Auth middleware
function authMiddleware(allowedRoles) {
  return (req, res, next) => {
    const auth = req.headers['authorization'];
    if (!auth || !auth.startsWith('Bearer ')) {
      return res.status(401).json({ error: { code: 'unauthenticated', message: 'Missing or invalid authorization' } });
    }
    
    const token = auth.slice(7);
    const role = tokenToRole.get(token);
    
    if (!role) {
      return res.status(401).json({ error: { code: 'unauthenticated', message: 'Unknown token' } });
    }
    
    if (!allowedRoles.includes(role.type)) {
      return res.status(403).json({ error: { code: 'forbidden', message: 'Insufficient permissions' } });
    }
    
    req.role = role;
    next();
  };
}

// Idempotency middleware
function idempotencyMiddleware(req, res, next) {
  const key = req.headers['idempotency-key'];
  
  if (!key || key.length < 1 || key.length > 200) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid idempotency key' } });
  }
  
  const keyHash = getKeyHash(key);
  
  if (idempotencyStore.has(keyHash)) {
    return res.status(idempotencyStore.get(keyHash).status).json(idempotencyStore.get(keyHash).body);
  }
  
  req.idempotencyKey = key;
  req.idempotencyKeyHash = keyHash;
  next();
}

// Day middleware
function dayMiddleware(req, res, next) {
  const { day } = req.body;
  
  if (day === undefined || !Number.isInteger(day) || day < 0) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid day' } });
  }
  
  if (day < state.highestDay) {
    return res.status(409).json({ error: { code: 'stale_time', message: 'Stale time' } });
  }
  
  req.day = day;
  next();
}

// Unknown ID handler
function handleUnknownId(res, idType, id) {
  res.status(404).json({ error: { code: 'not_found', message: `${idType} not found: ${id}` } });
}

// ============ API ROUTES ============

// Health
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Reset
app.post('/_test/reset', (req, res) => {
  const { teams, deployments, feed_token, scanner_token, ops_token } = req.body;
  
  state.highestDay = 0;
  state.teams = teams || [];
  state.deployments = deployments || [];
  state.feedToken = feed_token;
  state.scannerToken = scanner_token;
  state.opsToken = ops_token;
  
  state.releases = [];
  state.advisories = [];
  state.scans = [];
  state.plans = [];
  state.yanks = [];
  state.freezes = [];
  state.acceptances = [];
  idempotencyStore.clear();
  
  tokenToRole.clear();
  for (const team of teams || []) {
    tokenToRole.set(team.token, { type: 'team', team_id: team.team_id });
  }
  if (feed_token) tokenToRole.set(feed_token, { type: 'feed' });
  if (scanner_token) tokenToRole.set(scanner_token, { type: 'scanner' });
  if (ops_token) tokenToRole.set(ops_token, { type: 'ops' });
  
  saveState();
  res.status(204).send();
});

// Export
app.get('/_test/export', (req, res) => {
  const exportData = {
    highestDay: state.highestDay,
    teams: state.teams,
    deployments: state.deployments,
    feedToken: state.feedToken,
    scannerToken: state.scannerToken,
    opsToken: state.opsToken,
    releases: state.releases,
    advisories: state.advisories,
    scans: state.scans,
    plans: state.plans,
    yanks: state.yanks,
    freezes: state.freezes,
    acceptances: state.acceptances,
    idempotency: Object.fromEntries(idempotencyStore)
  };
  res.status(200).json(exportData);
});

// Import
app.post('/_test/import', (req, res) => {
  const { highestDay, teams, deployments, feedToken, scannerToken, opsToken,
          releases, advisories, scans, plans, yanks, freezes, acceptances, idempotency } = req.body;
  
  state.highestDay = highestDay || 0;
  state.teams = teams || [];
  state.deployments = deployments || [];
  state.feedToken = feedToken;
  state.scannerToken = scannerToken;
  state.opsToken = opsToken;
  state.releases = releases || [];
  state.advisories = advisories || [];
  state.scans = scans || [];
  state.plans = plans || [];
  state.yanks = yanks || [];
  state.freezes = freezes || [];
  state.acceptances = acceptances || [];
  
  idempotencyStore.clear();
  if (idempotency) {
    for (const [key, value] of Object.entries(idempotency)) {
      idempotencyStore.set(key, value);
    }
  }
  
  tokenToRole.clear();
  for (const team of state.teams) {
    tokenToRole.set(team.token, { type: 'team', team_id: team.team_id });
  }
  if (state.feedToken) tokenToRole.set(state.feedToken, { type: 'feed' });
  if (state.scannerToken) tokenToRole.set(state.scannerToken, { type: 'scanner' });
  if (state.opsToken) tokenToRole.set(state.opsToken, { type: 'ops' });
  
  saveState();
  res.status(204).send();
});

// Tokens endpoint
app.post('/tokens', authMiddleware(['ops']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { role, feed, scanner, team_id, token } = req.body;
  
  const roleSpecified = role ? 1 : 0;
  const feedSpecified = feed ? 1 : 0;
  const scannerSpecified = scanner ? 1 : 0;
  
  if (roleSpecified + feedSpecified + scannerSpecified !== 1) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Must specify exactly one role spec' } });
  }
  
  if (team_id && !role) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'team_id requires role' } });
  }
  if (!team_id && role) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'role requires team_id' } });
  }
  
  if (tokenToRole.has(token)) {
    return res.status(409).json({ error: { code: 'token_taken', message: 'Token already in use' } });
  }
  
  if (role) {
    const team = state.teams.find(t => t.team_id === team_id);
    if (!team) {
      return handleUnknownId(res, 'team', team_id);
    }
    tokenToRole.delete(team.token);
    team.token = token;
  } else if (feed) {
    if (state.feedToken) tokenToRole.delete(state.feedToken);
    state.feedToken = token;
  } else if (scanner) {
    if (state.scannerToken) tokenToRole.delete(state.scannerToken);
    state.scannerToken = token;
  }
  
  tokenToRole.set(token, { type: role });
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 200, body: { token: { team_id } } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(200).json({ token: { team_id } });
});

// Releases endpoint
app.post('/releases', authMiddleware(['feed']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { ecosystem, package: pkg, version, day, requires } = req.body;
  
  if (!isValidVersion(version)) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid version' } });
  }
  
  const existing = state.releases.find(r => 
    r.ecosystem === (ecosystem || 'plain') &&
    r.package === pkg &&
    r.version === version
  );
  
  if (existing) {
    return res.status(409).json({ error: { code: 'already_released', message: 'Already released' } });
  }
  
  const release = { ecosystem: ecosystem || 'plain', package: pkg, version, day };
  if (requires) release.requires = requires;
  
  state.releases.push(release);
  state.releases.sort((a, b) => `${a.ecosystem}/${a.package}/${a.version}`.localeCompare(`${b.ecosystem}/${b.package}/${b.version}`));
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 201, body: { release } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(201).json({ release });
});

// Advisories endpoint
app.post('/advisories', authMiddleware(['feed']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { advisory_id, ecosystem, package: pkg, ranges, severity, likelihood, day } = req.body;
  
  if (!/^[\w\-.:/]{1,64}$/.test(advisory_id)) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid advisory_id' } });
  }
  
  if (!Array.isArray(ranges) || ranges.length < 1 || ranges.length > 10) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Ranges must be 1-10' } });
  }
  
  if (!Number.isInteger(severity) || severity < 0 || severity > 100) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Severity must be 0-100' } });
  }
  
  if (!Number.isInteger(likelihood) || likelihood < 0 || likelihood > 1000) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Likelihood must be 0-1000' } });
  }
  
  const existing = state.advisories.find(a => a.advisory_id === advisory_id);
  if (existing) {
    return res.status(409).json({ error: { code: 'already_exists', message: 'Already exists' } });
  }
  
  const advisory = {
    advisory_id,
    ecosystem: ecosystem || 'plain',
    package: pkg,
    ranges,
    severity,
    likelihood,
    published_day: req.day,
    exploited_day: null,
    amended_day: null,
    withdrawn_day: null
  };
  
  state.advisories.push(advisory);
  state.advisories.sort((a, b) => a.advisory_id.localeCompare(b.advisory_id));
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 201, body: { advisory } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(201).json({ advisory });
});

// Exploit flagging
app.post('/advisories/:advisory_id/exploited', authMiddleware(['feed']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { advisory_id } = req.params;
  const advisory = state.advisories.find(a => a.advisory_id === advisory_id);
  
  if (!advisory) {
    return handleUnknownId(res, 'advisory', advisory_id);
  }
  
  if (advisory.withdrawn_day !== null) {
    return res.status(409).json({ error: { code: 'withdrawn', message: 'Withdrawn' } });
  }
  
  if (advisory.exploited_day !== null) {
    return res.status(409).json({ error: { code: 'already_exploited', message: 'Already exploited' } });
  }
  
  advisory.exploited_day = req.day;
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 200, body: { advisory } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(200).json({ advisory });
});

// Get advisory
app.get('/advisories/:advisory_id', authMiddleware(['ops']), (req, res) => {
  const { advisory_id } = req.params;
  const advisory = state.advisories.find(a => a.advisory_id === advisory_id);
  
  if (!advisory) {
    return handleUnknownId(res, 'advisory', advisory_id);
  }
  
  res.status(200).json({ advisory });
});

// Scans endpoint
app.post('/deployments/:deployment_id/scans', authMiddleware(['scanner']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { deployment_id } = req.params;
  const { packages } = req.body;
  
  const deployment = state.deployments.find(d => d.deployment_id === deployment_id);
  if (!deployment) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (!Array.isArray(packages)) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Packages must be array' } });
  }
  
  const seen = new Set();
  for (const pkg of packages) {
    const key = `${pkg.ecosystem || 'plain'}/${pkg.package}`;
    if (seen.has(key)) {
      return res.status(422).json({ error: { code: 'validation_failed', message: 'Duplicate package' } });
    }
    seen.add(key);
  }
  
  for (const pkg of packages) {
    const eco = pkg.ecosystem || 'plain';
    const release = state.releases.find(r => r.ecosystem === eco && r.package === pkg.package && r.version === pkg.version);
    if (!release) {
      return res.status(409).json({ error: { code: 'unknown_release', message: 'Unknown release' } });
    }
  }
  
  const scan = {
    deployment_id,
    day: req.day,
    seq: state.scans.filter(s => s.deployment_id === deployment_id).length,
    packages
  };
  
  state.scans.push(scan);
  state.scans.sort((a, b) => a.day - b.day || a.seq - b.seq);
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 200, body: { deployment } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(200).json({ deployment });
});

// Get deployment
app.get('/deployments/:deployment_id', authMiddleware(['team', 'ops']), (req, res) => {
  const { deployment_id } = req.params;
  const { team_id } = req.role;
  
  const deployment = state.deployments.find(d => d.deployment_id === deployment_id);
  if (!deployment) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (req.role.type === 'team' && deployment.team_id !== team_id) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  const deploymentScans = state.scans
    .filter(s => s.deployment_id === deployment_id)
    .sort((a, b) => b.day - a.day || b.seq - a.seq);
  
  const packages = deploymentScans.length > 0 
    ? deploymentScans[0].packages.map(p => ({
        ecosystem: p.ecosystem || 'plain',
        package: p.package,
        version: p.version
      }))
    : [];
  
  res.status(200).json({
    deployment: {
      deployment_id: deployment.deployment_id,
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      packages,
      last_scan_day: deploymentScans.length > 0 ? deploymentScans[0].day : null
    }
  });
});

// Update deployment
app.post('/deployments/:deployment_id/changes', authMiddleware(['ops']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { deployment_id } = req.params;
  const { criticality, windows } = req.body;
  
  const deployment = state.deployments.find(d => d.deployment_id === deployment_id);
  if (!deployment) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (criticality !== undefined) {
    if (!Number.isInteger(criticality) || criticality < 1 || criticality > 5) {
      return res.status(422).json({ error: { code: 'validation_failed', message: 'Criticality must be 1-5' } });
    }
    deployment.criticality = criticality;
  }
  
  if (windows !== undefined) {
    if (!Array.isArray(windows) || windows.length === 0 || new Set(windows).size !== windows.length) {
      return res.status(422).json({ error: { code: 'validation_failed', message: 'Windows must be unique' } });
    }
    for (const w of windows) {
      if (!Number.isInteger(w) || w < 0 || w > 6) {
        return res.status(422).json({ error: { code: 'validation_failed', message: 'Windows must be 0-6' } });
      }
    }
    deployment.windows = windows;
  }
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 200, body: { deployment } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(200).json({ deployment });
});

// Yanks endpoint
app.post('/yanks', authMiddleware(['feed']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { ecosystem, package: pkg, version, day } = req.body;
  
  const release = state.releases.find(r => 
    r.ecosystem === (ecosystem || 'plain') &&
    r.package === pkg &&
    r.version === version
  );
  
  if (!release) {
    return res.status(409).json({ error: { code: 'unknown_release', message: 'Release not found' } });
  }
  
  const existingYank = state.yanks.find(y => 
    y.ecosystem === (ecosystem || 'plain') &&
    y.package === pkg &&
    y.version === version
  );
  
  if (existingYank) {
    return res.status(409).json({ error: { code: 'already_yanked', message: 'Already yanked' } });
  }
  
  const yank = {
    ecosystem: ecosystem || 'plain',
    package: pkg,
    version: version,
    day: req.day
  };
  
  state.yanks.push(yank);
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 200, body: { yank } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(200).json({ yank });
});

// Freezes endpoint
app.post('/freezes', authMiddleware(['team', 'ops']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { deployment_id, from, until } = req.body;
  const { team_id } = req.role;
  
  const deployment = state.deployments.find(d => d.deployment_id === deployment_id);
  if (!deployment) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (req.role.type === 'team' && deployment.team_id !== team_id) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (from < req.day) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'from must be >= day' } });
  }
  
  if (until < from) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'until must be >= from' } });
  }
  
  const freeze = { deployment_id, from, until, day: req.day };
  
  state.freezes.push(freeze);
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 201, body: { freeze } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(201).json({ freeze });
});

// Acceptances endpoint
app.post('/acceptances', authMiddleware(['team', 'ops']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { deployment_id, advisory_id, until } = req.body;
  const { team_id } = req.role;
  
  const deployment = state.deployments.find(d => d.deployment_id === deployment_id);
  if (!deployment) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (req.role.type === 'team' && deployment.team_id !== team_id) {
    return handleUnknownId(res, 'deployment', deployment_id);
  }
  
  if (until < req.day) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'until must be >= day' } });
  }
  
  // Check if exposure exists for this advisory
  const advisory = state.advisories.find(a => a.advisory_id === advisory_id);
  if (!advisory) {
    return res.status(409).json({ error: { code: 'not_exposed', message: 'Advisory not found' } });
  }
  
  const acceptance = { deployment_id, advisory_id, from: req.day, until, day: req.day };
  
  state.acceptances.push(acceptance);
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 201, body: { acceptance } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(201).json({ acceptance });
});

// Exposures endpoint
app.get('/exposures', authMiddleware(['team', 'ops']), (req, res) => {
  const { team_id } = req.role;
  const { deployment_id: filterDeployment, ecosystem, limit = 100, after } = req.query;
  
  const limitNum = parseInt(limit, 10);
  if (isNaN(limitNum) || limitNum < 1 || limitNum > 500) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Limit must be 1-500' } });
  }
  
  if (ecosystem && !['plain', 'wren', 'heron', 'crane'].includes(ecosystem)) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid ecosystem' } });
  }
  
  if (after) {
    const parts = after.split('/');
    if (parts.length !== 2) {
      return res.status(422).json({ error: { code: 'validation_failed', message: 'Invalid after format' } });
    }
  }
  
  // Collect exposures
  const exposures = [];
  
  for (const deployment of state.deployments) {
    // Filter by team permission
    if (req.role.type === 'team' && deployment.team_id !== team_id) {
      continue;
    }
    
    // Filter by deployment if specified
    if (filterDeployment && deployment.deployment_id !== filterDeployment) {
      continue;
    }
    
    // Get latest scan for this deployment
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const packages = deploymentScans.length > 0 ? deploymentScans[0].packages : [];
    
    // Check each advisory
    for (const advisory of state.advisories) {
      // Filter by ecosystem if specified
      if (ecosystem && advisory.ecosystem !== ecosystem) {
        continue;
      }
      
      // Check each package in scan
      for (const pkg of packages) {
        if (pkg.ecosystem === advisory.ecosystem && pkg.package === advisory.package) {
          if (versionInRanges(pkg.version, advisory.ranges)) {
            const fixBy = getFixByDay(Math.min(...deploymentScans.map(s => s.day), req.day), advisory.severity);
            
            exposures.push({
              deployment_id: deployment.deployment_id,
              advisory_id: advisory.advisory_id,
              ecosystem: advisory.ecosystem,
              package: advisory.package,
              version: pkg.version,
              opened_day: deploymentScans.length > 0 ? Math.min(...deploymentScans.map(s => s.day)) : 0,
              fix_by: fixBy,
              exploited: advisory.exploited_day !== null,
              overdue: req.day > fixBy
            });
          }
        }
      }
    }
  }
  
  // Sort by deployment_id, then advisory_id
  exposures.sort((a, b) => {
    const depCmp = a.deployment_id.localeCompare(b.deployment_id);
    if (depCmp !== 0) return depCmp;
    return a.advisory_id.localeCompare(b.advisory_id);
  });
  
  // Apply 'after' filter
  let startIdx = 0;
  if (after) {
    const [afterDeploy, afterAdv] = after.split('/');
    const idx = exposures.findIndex(e => e.deployment_id === afterDeploy && e.advisory_id === afterAdv);
    if (idx >= 0) startIdx = idx + 1;
  }
  
  const paginated = exposures.slice(startIdx, startIdx + limitNum);
  const hasMore = startIdx + limitNum < exposures.length;
  
  res.status(200).json({ exposures: paginated, has_more: hasMore });
});

// Plans endpoint
app.post('/plans', authMiddleware(['ops']), dayMiddleware, idempotencyMiddleware, (req, res) => {
  const { day, slots } = req.body;
  
  if (!Number.isInteger(slots) || slots < 0 || slots > 1000) {
    return res.status(422).json({ error: { code: 'validation_failed', message: 'Slots must be 0-1000' } });
  }
  
  // Check if plan already exists for this day
  const existingPlan = state.plans.find(p => p.day === day);
  if (existingPlan) {
    return res.status(409).json({ error: { code: 'already_planned', message: 'Plan already exists for this day' } });
  }
  
  // Find all open exposures
  const exposures = [];
  
  for (const deployment of state.deployments) {
    if (!inWindows(deployment, day)) {
      continue;
    }
    
    // Check if deployment is frozen
    const frozen = state.freezes.some(f => 
      f.deployment_id === deployment.deployment_id &&
      f.from <= day &&
      f.until >= day
    );
    
    if (frozen) {
      continue;
    }
    
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const packages = deploymentScans.length > 0 ? deploymentScans[0].packages : [];
    
    for (const advisory of state.advisories) {
      for (const pkg of packages) {
        if (pkg.ecosystem === advisory.ecosystem && pkg.package === advisory.package) {
          if (versionInRanges(pkg.version, advisory.ranges)) {
            // Find releasing versions that would close the exposure
            const closingReleases = state.releases.filter(r => 
              r.ecosystem === advisory.ecosystem &&
              r.package === advisory.package &&
              compareVersions(r.version, pkg.version) > 0
            );
            
            // Remove yanked releases
            const yanked = state.yanks.some(y => 
              y.ecosystem === advisory.ecosystem &&
              y.package === advisory.package &&
              y.version === r.version
            );
            
            if (!yanked && closingReleases.length > 0) {
              exposures.push({
                deployment_id: deployment.deployment_id,
                advisory_id: advisory.advisory_id,
                package: advisory.package,
                version: pkg.version,
                weight: deployment.criticality * advisory.severity *
                  (advisory.exploited_day !== null ? 10 : 1) *
                  (req.day > getFixByDay(Math.min(...deploymentScans.map(s => s.day)), advisory.severity) ? 5 : 1)
              });
            }
          }
        }
      }
    }
  }
  
  // Sort by weight (desc), deployment_id, advisory_id
  exposures.sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    const depCmp = a.deployment_id.localeCompare(b.deployment_id);
    if (depCmp !== 0) return depCmp;
    return a.advisory_id.localeCompare(b.advisory_id);
  });
  
  // Generate plan
  const upgrades = [];
  const done = new Set();
  
  for (const exp of exposures) {
    if (upgrades.length >= slots) break;
    
    const key = `${exp.deployment_id}/${exp.package}`;
    if (done.has(key)) continue;
    
    // Find oldest released version that closes exposure
    const deployment = state.deployments.find(d => d.deployment_id === exp.deployment_id);
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === exp.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const currentVersion = deploymentScans.length > 0 
      ? deploymentScans[0].packages.find(p => p.ecosystem === exp.ecosystem && p.package === exp.package)?.version 
      : null;
    
    if (!currentVersion) continue;
    
    // Find closing version
    const closing = state.releases.find(r => 
      r.ecosystem === exp.ecosystem &&
      r.package === exp.package &&
      compareVersions(r.version, currentVersion) > 0
    );
    
    if (!closing) continue;
    
    // Check if yanked
    if (state.yanks.some(y => y.ecosystem === exp.ecosystem && y.package === exp.package && y.version === closing.version)) {
      continue;
    }
    
    upgrades.push({
      deployment_id: exp.deployment_id,
      ecosystem: exp.ecosystem,
      package: exp.package,
      version: closing.version
    });
    
    done.add(key);
  }
  
  // Store plan
  const plan = { day, slots, upgrades };
  state.plans.push(plan);
  
  idempotencyStore.set(req.idempotencyKeyHash, { status: 201, body: { plan } });
  
  state.highestDay = Math.max(state.highestDay, req.day);
  saveState();
  
  res.status(201).json({ plan });
});

// Summary endpoint
app.get('/summary', authMiddleware(['ops']), (req, res) => {
  const { team_id } = req.role;
  
  // Collect open exposures
  const exposures = [];
  
  for (const deployment of state.deployments) {
    const deploymentScans = state.scans
      .filter(s => s.deployment_id === deployment.deployment_id)
      .sort((a, b) => b.day - a.day || b.seq - a.seq);
    
    const packages = deploymentScans.length > 0 ? deploymentScans[0].packages : [];
    
    for (const advisory of state.advisories) {
      for (const pkg of packages) {
        if (pkg.ecosystem === advisory.ecosystem && pkg.package === advisory.package) {
          if (versionInRanges(pkg.version, advisory.ranges)) {
            const exposureDay = Math.min(...deploymentScans.map(s => s.day));
            const fixBy = getFixByDay(exposureDay, advisory.severity);
            
            exposures.push({
              deployment_id: deployment.deployment_id,
              advisory_id: advisory.advisory_id,
              fix_by: fixBy,
              exploited: advisory.exploited_day !== null
            });
          }
        }
      }
    }
  }
  
  // Calculate risk
  let risk = 0;
  for (const exp of exposures) {
    const deployment = state.deployments.find(d => d.deployment_id === exp.deployment_id);
    const advisory = state.advisories.find(a => a.advisory_id === exp.advisory_id);
    
    risk += deployment.criticality * advisory.severity *
      (advisory.exploited_day !== null ? 10 : 1) *
      (state.highestDay > exp.fix_by ? 5 : 1);
  }
  
  const overdue = exposures.filter(e => state.highestDay > e.fix_by).length;
  const exploited = exposures.filter(e => e.exploited).length;
  
  res.status(200).json({
    day: state.highestDay,
    open_exposures: exposures.length,
    overdue,
    exploited_open: exploited,
    risk
  });
});

// Dashboard endpoint
app.get('/dashboard', (req, res) => {
  const html = `<!DOCTYPE html>
<html>
<head>
  <title>Exposure Dashboard</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 20px; }
    .header { margin-bottom: 20px; }
    .token-input { padding: 8px; margin-right: 10px; }
    .btn { padding: 8px 16px; cursor: pointer; }
    .error { color: red; margin: 10px 0; }
    .hidden { display: none; }
    table { border-collapse: collapse; width: 100%; margin-top: 20px; }
    th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
    th { background: #f5f5f5; }
    .exploited { background: #ffcccc; }
    .overdue { background: #ffe0b2; }
  </style>
</head>
<body>
  <div class="header">
    <label for="token-input">Ops Token:</label>
    <input type="text" id="token-input" class="token-input" placeholder="Enter ops token">
    <button id="open-btn" class="btn">Load</button>
    <button id="refresh-btn" class="btn" disabled>Refresh</button>
  </div>
  
  <div id="error" class="error hidden"></div>
  
  <div id="results" class="hidden">
    <h2>Fleet Summary</h2>
    <p>Day: <span id="summary-day">0</span></p>
    <p>Open Exposures: <span id="summary-open-exposures">0</span></p>
    <p>Overdue: <span id="summary-overdue">0</span></p>
    <p>Exploited: <span id="summary-exploited-open">0</span></p>
    <p>Risk: <span id="summary-risk">0</span></p>
    
    <h2>Exposures</h2>
    <div style="margin: 10px 0;">
      <label>Ecosystem: </label>
      <select id="ecosystem-filter">
        <option value="">All</option>
        <option value="plain">plain</option>
        <option value="wren">wren</option>
        <option value="heron">heron</option>
        <option value="crane">crane</option>
      </select>
    </div>
    
    <div id="exposures"></div>
  </div>
  
  <script>
    let currentSummary = null;
    
    document.getElementById('open-btn').addEventListener('click', loadSummary);
    document.getElementById('refresh-btn').addEventListener('click', loadSummary);
    
    function showError(msg) {
      const el = document.getElementById('error');
      el.textContent = msg;
      el.classList.remove('hidden');
    }
    
    async function loadSummary() {
      const token = document.getElementById('token-input').value;
      const errorEl = document.getElementById('error');
      const resultsEl = document.getElementById('results');
      
      errorEl.classList.add('hidden');
      resultsEl.classList.add('hidden');
      
      try {
        const res = await fetch('/summary', {
          headers: { 'Authorization': 'Bearer ' + token }
        });
        
        if (res.status === 403 || res.status === 401) {
          showError('Invalid token');
          return;
        }
        
        if (!res.ok) {
          throw new Error('Failed to load');
        }
        
        const data = await res.json();
        currentSummary = data;
        
        document.getElementById('summary-day').textContent = data.day;
        document.getElementById('summary-open-exposures').textContent = data.open_exposures;
        document.getElementById('summary-overdue').textContent = data.overdue;
        document.getElementById('summary-exploited-open').textContent = data.exploited_open;
        document.getElementById('summary-risk').textContent = data.risk;
        
        resultsEl.classList.remove('hidden');
        document.getElementById('refresh-btn').disabled = false;
        
        loadExposures();
      } catch (e) {
        showError('Failed to load: ' + e.message);
      }
    }
    
    async function loadExposures() {
      const token = document.getElementById('token-input').value;
      const ecosystem = document.getElementById('ecosystem-filter').value;
      
      let url = '/exposures?limit=50';
      if (ecosystem) url += '&ecosystem=' + encodeURIComponent(ecosystem);
      
      try {
        const res = await fetch(url, {
          headers: { 'Authorization': 'Bearer ' + token }
        });
        
        if (!res.ok) throw new Error('Failed');
        
        const data = await res.json();
        const container = document.getElementById('exposures');
        container.innerHTML = '';
        
        if (data.exposures.length === 0) {
          container.innerHTML = '<p>No exposures found.</p>';
          return;
        }
        
        const table = document.createElement('table');
        table.innerHTML = `
          <thead><tr>
            <th>Deployment</th>
            <th>Advisory</th>
            <th>Package</th>
            <th>Version</th>
            <th>Due</th>
            <th>State</th>
          </tr></thead>
          <tbody></tbody>
        `;
        
        for (const exp of data.exposures) {
          let stateClass = '';
          let stateText = 'open';
          if (exp.exploited) { stateClass = 'exploited'; stateText = 'exploited'; }
          else if (exp.overdue) { stateClass = 'overdue'; stateText = 'overdue'; }
          
          const tr = document.createElement('tr');
          tr.className = stateClass;
          tr.innerHTML = \`
            <td>\${exp.deployment_id}</td>
            <td>\${exp.advisory_id}</td>
            <td>\${exp.ecosystem} \${exp.package}</td>
            <td>\${exp.version}</td>
            <td>\${exp.fix_by}</td>
            <td>\${stateText}</td>
          \`;
          table.querySelector('tbody').appendChild(tr);
        }
        
        container.appendChild(table);
      } catch (e) {
        console.error(e);
      }
    }
    
    document.getElementById('ecosystem-filter').addEventListener('change', loadExposures);
  </script>
</body>
</html>`;
  
  res.status(200).send(html);
});

// Start server
app.listen(PORT, () => {
  console.log(`Exposure Service running on port ${PORT}`);
  
  // Load saved state if exists
  loadState();
});
