# Design Note for Exposure Track Stages 1-4

## Architecture Overview

```
HTTP Server (port $PORT)
    │
    ├── Request Validation Layer
    │   ├── Token authentication (feed/scanner/ops/team)
    │   ├── Idempotency-Key handling
    │   ├── Stale time checks (day ordering)
    │   └── Schema validation
    │
    ├── State Manager
    │   ├── In-memory store with disk persistence
    │   ├── Version comparison per ecosystem (plain/wren/heron/crane)
    │   └── Range containment logic
    │
    ├── Entity Managers
    │   ├── ReleaseManager: package→version sets, yanks
    │   ├── AdvisoryManager: exposures, fixes, amendments, withdrawals
    │   ├── DeploymentManager: criticality, windows, scans, freezes
    │   ├── ExposureManager: open/closed tracking, fix-by days, weights
    │   └── PlanManager: slot-based planning, dependency resolution
    │
    └── Storage Layer
        ├── In-memory state (for restart recovery)
        └── Disk persistence (stage_N/state.json)
```

## Component Details

### 1. HTTP API (`api/`)

- **Routes**: `/health`, `/_test/*`, `/tokens`, `/releases`, `/advisories/*`, `/deployments/*`, `/exposures`, `/plans`, `/summary`, `/dashboard`, `/yanks`, `/freezes`, `/acceptances`
- **Authz**: Per-caller permissions (feed, scanner, ops, team)
- **Error codes**: `validation_failed`, `unauthenticated`, `forbidden`, `not_found`, `stale_time`, `already_*`, `idempotency_key_reuse`, `withdrawn`, `before_publication`, `unknown_release`, `not_exposed`

### 2. State Store (`state/`)

All entities stored in memory with periodic disk sync:

- `teams`: `{team_id, token}`
- `deployments`: `{deployment_id, team_id, criticality, windows, freeze_ranges}`
- `packages`: `{ecosystem, package} → releases (sorted), yanks`
- `advisories`: `{advisory_id, package, ranges, severity, likelihood, published_day, exploited_day, amended_day, withdrawn_day}`
- `scans`: `{deployment_id, day, seq, packages}`
- `exposures`: `{deployment_id, advisory_id}` pairs with `opened_day`, `version`
- `plans`: `{day, slots, upgrades}`
- `acceptances`: `{deployment_id, advisory_id, from, until}`

### 3. Version Comparison (`state/version.py`)

Each ecosystem has its own parsing and comparison:

- **plain**: `MAJOR.MINOR.PATCH` (strict semantic versioning)
- **wren**: PEP 440-like with release+pre-release+build-metadata
- **heron**: Debian-style with epoch and suffixes (a/b/rc/dev/.post)
- **crane**: Debian dpkg-style with epoch, upstream, revision, tilde priority

### 4. Exposure Logic

A deployment is exposed to an advisory when:
- It runs a package in the advisory's ranges
- The exposure opens on the day the condition starts
- `fix_by = opened_day + [7, 30, 90, 180]` based on severity bands (≥90, ≥70, ≥40, <40)

Weight calculation (stage 11):
```
weight = criticality × severity × (10 if exploited_day ≤ day else 1) × (5 if day > fix_by else 1)
```

### 5. Plan Generation

Rules (stage 1):
1. What a deployment runs = its latest scan
2. Exposed while running version inside advisory ranges
3. Plans: only deployments in windows, released non-yanked versions, max 1 per deployment/package, max `slots` upgrades
4. Fewer than `slots` only if no further upgrade would close an exposure

Starting policy implementation:
1. List exposures for windowed deployments
2. Rank by weight (highest first), then deployment_id, then advisory_id
3. For each, add oldest released version newer than current that closes exposure
4. Stop when slots exhausted or no more closers

### 6. Persistence

On successful write: write `state/state.json` atomically.
On restart: load `state/state.json`, set highest accepted day.

### 7. Ecosystem Handling (S2+)

--packages have ecosystem prefix in API responses
- `GET /exposures?ecosystem=X` filters
- Upgrades of same version across deployments share slot for non-plain packages
- Yanks per ecosystem/package/version

### 8. Historical Queries (S3+)

- `GET /exposures?as_of=N` shows exposures at end of day N
- `GET /summary?as_of=N` shows summary as of day N
- `GET /deployments/D?as_of=N` shows deployment state at day N

### 9. Late Scans (S4+)

- Scan day can be up to 14 lower than highest accepted day
- Late scans update what the deployment ran only until a later scan
- `last_scan_day` = highest day among all scans

### 10. Advisory Revisions (S4+)

- Amendments: change ranges/severity from a given day
- Withdrawals: advisory exposes nothing after withdrawal day
- `exploited_day` with `since`: backdate exploitation

### 11. Accepted Risk (S4+)

- Team can accept risk until a day
- Accepted exposures: weight=0, not overdue
- `known` parameter shows state as service knew at a given time

## Build & Runtime

### Dockerfile
```dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE ${PORT:-8080}
CMD ["python", "-m", "app"]
```

### RUN.md
```markdown
# Exposure Service

```bash
docker build -t exposure .
docker run -e PORT=8080 -p 8080:8080 exposure
curl http://localhost:8080/health
```
```

### Runtime Constraints
- No outbound network at runtime
- 2 vCPU, 3 GiB RAM
- 1-second request timeout (10 seconds for `/_test/reset`, `/_test/import`)
- Disk volume persists across restarts
