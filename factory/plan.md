# Stage Plan for Exposure Track

## Overview

This plan describes the implementation of the Exposure backend service across four sequential stages. Each stage is a complete, buildable service that preserves all previous functionality while adding new features.

## Stages

| Stage | Goal | Tests | Acceptance Criteria |
|---|---|---|---|
| **S1** | Core exposure tracking: deployments, releases, advisories, scans, exposures with fix-by days, daily patch plans, summary, idempotency, stale_time, restart persistence | `challenges/exposure/test/test_sample.py` | All API endpoints pass; health returns 200; state persists across restarts |
| **S2** | Multi-ecosystem support (plain/wren/heron/crane), yanks, freezes, shared-slot planning, dashboard with required data-testid attributes | `challenges/exposure/test/test_sample.py` + ecosystem-specific tests | All version orders work; yanks/freezes affect planning; dashboard shows data correctly |
| **S3** | Package dependencies (requires chains), top-level package tracking, historical state queries (`as_of`) | `challenges/exposure/test/test_sample.py` + dependency tests | Dependency chains link packages; historical queries return correct state |
| **S4** | Advisory amendments/withdrawals, late exploit reporting, late scans, `known` timeline queries, accepted risk, upgrade failures | `challenges/exposure/test/test_sample.py` + revision tests |Amendments change behavior; late scans update history; risk acceptance removes weight |

## Build & Start Contract

- **Build**: `docker build -t dark-factory:stage-N .` in `stage-N/`
- **Start**: `docker run -e PORT=8080 -p 8080:8080 --network none dark-factory:stage-N`
- **Health**: `GET http://localhost:8080/health` → `200 {"status":"ok"}`

## Design Note Summary

**Components:**
- HTTP server on `$PORT` (8080)
- In-memory state with durability file persistence
- Request validation layer with token/authz checks
- State manager for releases, advisories, deployments, exposures, plans

**Boundaries:**
- `api/` - HTTP routes, validation, authz
- `state/` - Entity models, version/range logic
- `storage/` - In-memory + disk persistence
- `planner/` - Exposure tracking and plan generation

**Interfaces:**
- `GET /health` - Health check
- `POST /_test/reset` - State reset
- `POST /_test/export` / `POST /_test/import` - State transfer
- `GET /summary` - Fleet summary
- `POST /_test/import` - Import with cross-stage compatibility

**Assumptions:**
1. State fits in memory (spec limit: ~600 advisories, 300 deployments)
2. Disk persistence is sufficient for restart (no external database)
3. Single-threaded request processing (simplified concurrency model)
4. All requests arrive in chronological order by day
