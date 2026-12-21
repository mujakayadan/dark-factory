# Exposure Stage 2 Plan

## Overview

**Goal**: Extend the Stage 1 service to support multiple package ecosystems (`plain`, `wren`, `heron`, `crane`), yanked releases, deployment freezes, shared-slot upgrade planning, and a self-hosted operations dashboard.

## Architecture

### Key Design Decisions

| Component | Approach | Rationale |
|-----------|----------|-----------|
| Ecosystem support | Add `ecosystem` field to all package records | Stage 1 used implicit `plain` ecosystem; Stage 2 requires explicit ecosystem with 4 distinct formats |
| Version ordering | Ecosystem-specific parsers + comparators | Each ecosystem has unique version format and comparison rules spec-defined |
| Yanks | Add `yanked` set to state, check before plan generation | Yanked versions cannot be in plans but may still appear in scans |
| Freezes | Add `freezes` array to state with `[from, until]` ranges | Freeze days block upgrades; persisted across restarts |
| Shared slots | Group upgrades by (ecosystem, package, version tuple) for non-plain | One slot per unique upgrade target per ecosystem/package combination |
| Dashboard | Inline HTML served from GET /dashboard | No external dependencies, self-contained HTML page with all CSS/JS |

### State Schema Changes

```json
{
  "highestDay": 0,
  "teams": [...],
  "deployments": [...],
  "releases": [{"ecosystem": "wren", "package": "libz", "version": "1.2.0", "day": 0}],
  "advisories": [{"advisory_id": "A1", "ecosystem": "wren", "package": "libz", ...}],
  "scans": [{"deployment_id": "d1", "day": 0, "seq": 0, "packages": [{"ecosystem": "wren", "package": "libz", "version": "1.0.0"}]}],
  "exposures": [...],
  "plans": [...],
  "yanks": [{"ecosystem": "wren", "package": "libz", "version": "1.2.0", "day": 5}],
  "freezes": [{"deployment_id": "d1", "from": 10, "until": 15, "day": 5}],
  "idempotency": {...}
}
```

## Staged Implementation

### Stage 2.1: Ecosystem Infrastructure

**Goal**: Support all 4 ecosystems with their version formats and ordering rules

**Tasks**:
1. Implement ecosystem-specific version parsers and comparators
2. Add `ecosystem` field to all package-related data structures
3. Update version validation to be ecosystem-aware
4. Update `GET /exposures` to support `?ecosystem=<name>` filter

**Acceptance**:
- All version formats parse correctly (`plain`, `wren`, `heron`, `crane`)
- Version comparison following spec rules for each ecosystem
- Ecosystem filter works correctly on `/exposures`

**Tests**: `world_2.py` order tests, same tests

### Stage 2.2: Yanked Releases

**Goal**: Feed can yank releases; plans cannot upgrade to yanked versions

**Tasks**:
1. Implement `POST /yanks` endpoint
2. Store yanked versions in state
3. Skip yanked versions in plan generation
4. Handle idempotency-key for yank requests

**Acceptance**:
- Yanked releases cannot be targeted by plans
- Yank requests are idempotent per key
- Yanks persist across restarts

**Tests**: `world_2.py` yank tests

### Stage 2.3: Deployment Freezes

**Goal**: Teams/ops can freeze deployments; no upgrades on frozen days

**Tasks**:
1. Implement `POST /freezes` endpoint
2. Store freeze ranges in state
3. Skip frozen deployments in plan generation
4. Handle idempotency-key for freeze requests

**Acceptance**:
- Frozen deployments have no upgrades on their freeze days
- Freeze requests are idempotent per key
- Freeze ranges persist across restarts

**Tests**: `world_2.py` freeze tests

### Stage 2.4: Shared-Slot Planning

**Goal**: Non-plain upgrades of same package to same version share one slot

**Tasks**:
1. Modify plan generation to group non-plain upgrades
2. Count slots by unique (ecosystem, package, version) for non-plain
3. Plain upgrades each take their own slot
4. Follow spec §1 rules 3-4 for slot counting

**Acceptance**:
- One slot per unique (ecosystem, package, version) for wren/heron/crane
- One slot per plain upgrade
- Plan respects slot limit and stops early when no more closures

**Tests**: `world_2.py` planning tests

### Stage 2.5: Dashboard

**Goal**: Self-hosted HTML dashboard for operations team

**Tasks**:
1. Implement `GET /dashboard` serving HTML page
2. All required `data-testid` attributes present
3. Token input for ops authentication
4. Ecosystem filter dropdown (empty=all, plus 4 ecosystems)
5. Summary display: day, open_exposures, overdue, exploited_open, risk
6. Exposure list with all required fields

**Acceptance**:
- Dashboard page loads successfully
- All 15 required `data-testid` attributes present
- Token validation shown when invalid token entered
- Data refresh works correctly

**Tests**: Manual check for data-testid attributes

### Stage 2.6: Integration & Polish

**Goal**: End-to-end verification and test suite pass

**Tasks**:
1. Run full test suite `world_2.py`
2. Verify all Stage 1 tests still pass
3. Fix any integration issues
4. Update `Dockerfile`, `RUN.md` if needed

**Acceptance**:
- All Stage 1 tests pass
- All Stage 2 tests pass
- Container builds and runs with no network
- Health check returns 200

**Tests**: `world_2.py` full suite

## Build & Start Contract

**Build**:
```bash
npm install --omit=dev
```

**Start**:
```bash
PORT=8080 node src/index.js
```

**Health Check**:
```bash
GET /health
```

**Expected Response**:
```json
{"status": "ok"}
```

## Provided Tests

- `world_2.py` - Full test suite for Stage 2

## Constraints

- Never modify `stage-1/` or `room-1.json`
- No network access at runtime
- All state persisted to disk
- Idempotency-key required for all state-changing endpoints
- Container starts from clean checkout with `FROM node:20-alpine`

## Deliverables

- `stage-2/Dockerfile` - Build definition
- `stage-2/RUN.md` - Start instructions
- `stage-2/package.json` - Dependencies
- `stage-2/src/index.js` - Implementation
- `stage-2/state/` - State directory
