# Exposure Stage 2 Design Note

## Overview

Stage 2 extends the core service to support multiple package ecosystems (`plain`, `wren`, `heron`, `crane`), each with its own version format and ordering rules. New features include yanked releases, deployment freezes, shared-slot upgrade planning, and a self-hosted operations dashboard.

## Components

### 1. Runtime & Storage

- **Language/Frame**: Node.js/Express (retained from Stage 1)
- **Storage**: JSON files on disk (retained from Stage 1, extended)
- **Storage layout changes**:
  - `state.json`: Extended with `yanks` and `freezes` arrays (Stage 2 concepts)
  - Package records now include `ecosystem` field: `{ ecosystem, package, ... }`

### 2. Version Ordering by Ecosystem

Each ecosystem has its own version parser and comparer:

| Ecosystem | Format | Order Rules |
|-----------|--------|-------------|
| `plain` | `MAJOR.MINOR.PATCH` | Component-wise numeric comparison (same as Stage 1) |
| `wren` | `MAJOR.MINOR.PATCH[-pre][+build]` | Core version → pre-release existence → pre-release identifiers → build metadata ignored |
| `heron` | `[epoch!]release[preN|postN|devN]` | Epoch → release components → pre-release kind → pre-release number |
| `crane` | `[epoch:]upstream[-rev]` | Epoch → upstream parts (digit runs as numbers, others lexicographic with `~` < letters < `.` < `+`) → revision |

### 3. Key Extensions

#### Yanked Releases
- Feed publishes yanks via `POST /yanks`
- A yanked version cannot be targeted by plans
- Scans may still report yanked versions

#### Freezes
- Teams or ops can freeze deployments via `POST /freezes`
- On frozen days, no upgrades planned for that deployment
- Freeze ranges are `[from, until]` inclusive

#### Shared-Slot Planning
- For `wren`, `heron`, `crane`: upgrades of same package to same version share one slot
- For `plain`: each upgrade takes its own slot
- Rules 3-4 of spec §1 count slots, not individual upgrades

#### Dashboard (`GET /dashboard`)
- Self-hosted HTML page with no external dependencies
- Provides ops team interface for viewing fleet status
- Includes `data-testid` attributes for all required elements

### 4. Endpoints Added/Modified

| Path | Method | Caller | Purpose |
|------|--------|--------|---------|
| `/dashboard` | GET | - | Operations dashboard (HTML) |
| `/exposures` | GET | team/ops | Added `ecosystem` query param |
| `/yanks` | POST | feed | Mark release as yanked |
| `/freezes` | POST | team/ops | Freeze deployment for date range |
| `/releases` | POST | feed | Added `ecosystem` field |
| `/advisories` | POST | feed | Added `ecosystem` field |
| `/deployments/*/scans` | POST | scanner | Package records include ecosystem |

### 5. API Changes from Stage 1

- All package-related records now include `ecosystem` (defaults to `plain`)
- Package name in records is now `ecosystem/package` combined identifier
- `GET /exposures` supports optional `?ecosystem=<name>` filter
- Version validation is ecosystem-aware

## Build & Start Contract

**Build**: `npm install --omit=dev` (same as Stage 1)

**Start**: `PORT=8080 node src/index.js` (same as Stage 1)

**Health**: `GET /health` → `200 {"status":"ok"}`

**Dashboard**: `GET /dashboard` → `200 text/html` with embedded styles and scripts

## Isolation Notes

- All state stored in `state/` directory (relative to cwd)
- No external network access required at runtime
- Restart persistence via JSON files
- Yanks and freezes persisted across restarts
- Dashboard served from within same process (no static file server needed)
