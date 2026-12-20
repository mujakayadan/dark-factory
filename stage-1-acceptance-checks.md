# Stage 1 Independent Acceptance Checks

**Verifier seat:** @verify  
**Stage:** S1 - Core exposure tracking service  
**Spec:** `challenges/exposure/spec/stage-1.md`  
**Tests:** `challenges/exposure/test/world_1.py`  

---

## 1. Container Build Verification

### 1.1 Dockerfile Structure
- [ ] `stage-1/Dockerfile` exists
- [ ] First line is valid `FROM <image>` instruction
- [ ] All dependencies installed at build time
- [ ] No runtime network access required

### 1.2 Build & Start
- [ ] `docker build -t exposure-s1 .` succeeds
- [ ] `docker run -e PORT=8080 -p 8080:8080 --network none exposure-s1` starts service

---

## 2. Health Check

### 2.1 Basic Health
- [ ] `GET /health` returns `200 {"status": "ok"}`
- [ ] Health check works before and after any state operation

---

## 3. State Management

### 3.1 Reset (`POST /_test/reset`)
- [ ] Accepts valid reset body with teams, deployments, tokens
- [ ] Returns `204` on success
- [ ] Invalid body returns `422 validation_failed`
- [ ] After reset: highest_day=0, no releases/advisories/scans/plans

### 3.2 Export/Import (`GET /_test/export`, `POST /_test/import`)
- [ ] Export returns complete state document
- [ ] Import of valid export returns `204`
- [ ] Import restores all state (teams, deployments, releases, advisories, scans, plans)
- [ ] Import of malformed document returns `422 validation_failed`

---

## 4. Token Management

### 4.1 Token API (`POST /tokens`)
- [ ] Ops can issue feed token: returns `200`
- [ ] Ops can issue scanner token: returns `200`
- [ ] Ops can issue team token: returns `200`
- [ ] Unknown team returns `404 not_found`
- [ ] Token reuse returns `409 token_taken`
- [ ] Missing/invalid token for protected endpoints returns `401 unauthenticated`
- [ ] Wrong token role returns `403 forbidden`

---

## 5. Releases

### 5.1 Release API (`POST /releases`)
- [ ] Feed can publish release: returns `201`
- [ ] Package created on first release
- [ ] Duplicate release returns `409 already_released`
- [ ] Day validation: stale day returns `409 stale_time`
- [ ] Idempotency-Key required, repeat with same key returns original response

---

## 6. Advisories

### 6.1 Advisory API (`POST /advisories`)
- [ ] Feed can publish advisory: returns `201`
- [ ] Advisory includes advisory_id, package, ranges, severity, likelihood, published_day
- [ ] Known advisory_id returns `409 already_exists`
- [ ] Missing ranges returns `422 validation_failed`
- [ ] Invalid severity (not 0-100) returns `422 validation_failed`
- [ ] Invalid likelihood (not 0-1000) returns `422 validation_failed`

### 6.2 Exploited Flag (`POST /advisories/{id}/exploited`)
- [ ] Feed can flag advisory as exploited: returns `200`
- [ ] Already exploited advisory returns `409 already_exploited`
- [ ] Advisory shows `exploited_day` after flag

---

## 7. Deployments & Scans

### 7.1 Read Deployment (`GET /deployments/{id}`)
- [ ] Team (own) can read: returns `200`
- [ ] Team (other) cannot read: returns `404 not_found`
- [ ] Ops can read all: returns `200`
- [ ] Response includes deployment_id, team_id, criticality, windows, packages, last_scan_day

### 7.2 Report Scan (`POST /deployments/{id}/scans`)
- [ ] Scanner can report scan: returns `200`
- [ ] Empty packages means deployment runs nothing
- [ ] Duplicate package returns `422 validation_failed`
- [ ] Unknown release (package+version not released) returns `409 unknown_release`
- [ ] After scan, deployment shows `last_scan_day` and `packages`

### 7.3 Change Deployment (`POST /deployments/{id}/changes`)
- [ ] Ops can change criticality: returns `200`
- [ ] Ops can change windows: returns `200`
- [ ] Changes take effect from the request's day
- [ ] Changes don't affect existing exposures' fix_by days

---

## 8. Exposures

### 8.1 Exposure Listing (`GET /exposures`)
- [ ] Team (own) sees only their deployments' exposures
- [ ] Ops sees all exposures
- [ ] Response includes deployment_id, advisory_id, package, version, opened_day, fix_by, exploited, overdue
- [ ] Missing `deployment_id` query param returns `422 validation_failed`
- [ ] `after` pagination works correctly
- [ ] `limit` validation (1-500, default 100)

### 8.2 Exposure Computation
- [ ] Exposure opens when deployment runs version in advisory range
- [ ] Exposure closes when deployment runs version outside advisory range
- [ ] `exploited` field reflects advisory's `exploited_day`
- [ ] `overdue` is true when `accepted_day > fix_by`
- [ ] `fix_by = opened_day + days` based on severity bands

---

## 9. Plans

### 9.1 Plan Generation (`POST /plans`)
- [ ] Ops can generate plan: returns `201`
- [ ] Plan echoes day and slots
- [ ] Plan upgrades list correct format (deployment_id, package, version)
- [ ] `already_planned` day returns `409 already_planned`
- [ ] Slots validation (0-1000)

### 9.2 Plan Rules (Spec §1)
- [ ] Rule 3: Upgrades only on window days, only running packages, newer versions
- [ ] Rule 3: At most `slots` upgrades, at most one per (deployment, package)
- [ ] Rule 4: Plan makes fewer than `slots` only when no further upgrade would close exposure
- [ ] Plan doesn't change what deployment runs

---

## 10. Summary

### 10.1 Fleet Summary (`GET /summary`)
- [ ] Ops can read summary: returns `200`
- [ ] Summary includes day, open_exposures, overdue, exploited_open, risk
- [ ] Risk computed correctly using weight formula

### 10.2 Risk Calculation
- [ ] Weight = criticality × severity × exploit_factor × overdue_factor
- [ ] Exploit factor: 10 if exploited_day ≤ current_day, else 1
- [ ] Overdue factor: 5 if current_day > fix_by, else 1

---

## 11. Idempotency

### 11.1 Idempotency-Key Header
- [ ] Required on all state-changing requests (releases, advisories, scans, changes, tokens, plans)
- [ ] Missing key returns `422 validation_failed`
- [ ] Same key + same body returns same response (including refusals)
- [ ] Same key + different body returns `409 idempotency_key_reuse`
- [ ] Key persists across container restart

---

## 12. Stale Time

### 12.1 Day Validation
- [ ] Request with day < highest_accepted returns `409 stale_time`
- [ ] Highest accepted day only increases with 200/201 responses

---

## 13. Version & Range Validation

### 13.1 Version Format
- [ ] `MAJOR.MINOR.PATCH` - three non-negative integers
- [ ] No leading zeros (except `0` itself)
- [ ] Max 9 digits per component
- [ ] Invalid version returns `422 validation_failed`

### 13.2 Range Membership
- [ ] Version inside range when `v >= introduced` (or null) and `v < fixed` (or null)
- [ ] Range [null, fixed): all versions older than fixed
- [ ] Range [introduced, null): all versions at least introduced

---

## 14. Fix-by Days

### 14.1 Severity Bands
- [ ] Severity 90-100: fix_by = opened_day + 7
- [ ] Severity 70-89: fix_by = opened_day + 30
- [ ] Severity 40-69: fix_by = opened_day + 90
- [ ] Severity 0-39: fix_by = opened_day + 180

---

## 15. Test Harness Integration

### 15.1 Sample Tests
- [ ] `pytest challenges/exposure/test/stage_1/test_sample.py` passes

### 15.2 World 1 Tests
- [ ] Quarter simulation runs without errors
- [ ] Audit check passes after quarter completion

---

## 16. Container Gate (No Network Mode)

### 16.1 Network Isolation
- [ ] `docker run --network none` succeeds
- [ ] Service starts and responds to health check
- [ ] No outbound network calls visible during runtime

### 16.2 Persistence
- [ ] State survives `docker stop && docker start`
- [ ] Highest accepted day persists
- [ ] All releases, advisories, scans remain after restart

---

## 17. Performance

### 17.1 Request Time
- [ ] All requests complete within 1 second (spec §2 limit)
- [ ] Reset/import complete within 10 seconds

### 17.2 Concurrency
- [ ] Concurrent requests handled correctly (up to 50 in flight)

---

## Notes

- Independent acceptance checks written from spec and provided tests
- No implementation shortcuts shared with @builder
- All checks use the official harness on remote Docker host (`165.22.36.54`)
- Verdict based on: provided tests + independent checks + release gate
