# Exposure Stage 1 Design Note

## Overview

Stage 1 builds the core Exposure service: tracking software deployments, vulnerability advisories, exposures (deployment-vulnerability pairs), and generating daily patch plans.

## Components

### 1. Runtime & Storage

- **Language/Frame**: Node.js/Express (lightweight, no build step, good Docker support)
- **Storage**: JSON files on disk (survives restart, no external DB needed)
- **Storage layout**:
  - `state.json`: Teams, deployments, feed/scanner/ops tokens
  - `releases.json`: Package name → list of versions (sorted)
  - `advisories.json`: Advisory ID → advisory record
  - `scans.json`: Deployment ID → list of (day, packages) tuples
  - `changes.json`: Deployment ID → list of(day, criticality, windows) tuples
  - `plans.json`: Day → plan record
  - `tokens.json`: Token → (role, day) mapping
  - `keyindex.json`: (caller_type, idempotency_key) → (status, body)
  - `meta.json`:highest_day

### 2. Endpoints (by caller role)

| Path | Method | Caller | Purpose |
|---|---|---|---|
| `/health` | GET | - | Service readiness |
| `/_test/reset` | POST | - | Initialize state |
| `/_test/export` | GET | - | Export full state |
| `/_test/import` | POST | - | Import state |
| `/tokens` | POST | ops | Issue new tokens |
| `/releases` | POST | feed | Publish release |
| `/advisories` | POST | feed | Publish advisory |
| `/advisories/{id}/exploited` | POST | feed | Flag as exploited |
| `/deployments/{id}/scans` | POST | scanner | Report what runs |
| `/deployments/{id}` | GET | team (own), ops | Get deployment |
| `/deployments/{id}/changes` | POST | ops | Update deployment |
| `/exposures` | GET | team (own), ops | List open exposures |
| `/plans` | POST | ops | Generate daily plan |
| `/summary` | GET | ops | Fleet summary |

### 3. Key Algorithmic Pieces

**Version comparison**: `MAJOR.MINOR.PATCH` parsed as 3 integers, compared component-wise.

**Range membership**: A version is inside a range `[introduced, fixed)` when:
- `v >= introduced` (or `introduced` is null)
- `v < fixed` (or `fixed` is null)

**Exposure fix-by**: Based on severity thresholds:
- ≥90: +7 days
- 70-89: +30 days  
- 40-69: +90 days
- <40: +180 days

**Plan generation** (per spec §1 rules 3,4):
1. List exposures on window days with a newer released version that would close the exposure
2. Sort by weight (criticality × severity × exploit_factor × overdue_factor), then deployment_id, then advisory_id
3. Take upgrades in order, at most one per (deployment, package) and at most `slots` total
4. Stop early only when no further upgrade would close an exposure

**Weight calculation**:
```
criticality × severity × (10 if exploited_day ≤ day) × (5 if day > fix_by)
```

## Build & Start Contract

**Build**: `npm install` (install dependencies)

**Start**: `PORT=8080 node server.js`

**Health**: `GET /health` → `200 {"status":"ok"}`

## Isolation Notes

- All state stored in `data/` directory (relative to cwd)
- Noexternal network access required at runtime
- Restart persistence via JSON files
- Idempotency keys scoped to caller type (feed/scanner/team/ops)
