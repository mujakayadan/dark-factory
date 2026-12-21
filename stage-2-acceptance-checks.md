# Stage 2 Independent Acceptance Checks

**Verifier**: @mujakayadan/verify  
**Prepared**: 2026-12-20  
**Tests**: `world_2.py` (Stage 2 tests)

---

## 1. Environment Checks

- [ ] Worktree reset to exact commit SHA from `READY-FOR-VERIFY`
- [ ] `git status` shows clean working tree
- [ ] Docker image builds from `stage-2/Dockerfile` starting with `FROM node:20-alpine`
- [ ] Build completes without network access
- [ ] No `node_modules/` in committed source
- [ ] No `.git` in committed source

---

## 2. Version Ordering Tests (Ecosystem Infrastructure)

### plain ecosystem
- [ ] `1.9.0` < `1.10.0` (numeric comparison)
- [ ] `1.0.0` == `1.0.0` (same version)
- [ ] `2.0.0` > `1.9.9` (major then minor then patch)

### wren ecosystem
- [ ] `2.0.0-rc.1` < `2.0.0` (pre-release older than release)
- [ ] `1.4.0-rc.2` < `1.4.0-rc.11` (pre-release numeric comparison)
- [ ] `1.4.0+build.1` == `1.4.0` (build metadata ignored)
- [ ] `1.4.0-alpha.1` < `1.4.0-beta.1` (alpha < beta in pre-release)

### heron ecosystem
- [ ] `1!0.1` > `2.0` (epoch comparison)
- [ ] `2.0` < `2.0a1` < `2.0b1` < `2.0rc1` < `2.0` < `2.0.post1`
- [ ] `2.0.dev0` < `2.0a1` (dev < a < b < rc < release < post)

### crane ecosystem
- [ ] `1.0~rc1-1` < `1.0-1` (~ < end of run)
- [ ] `0:1.0-1` < `1.0-1` (epoch comparison)
- [ ]_digit runs compared as numbers with leading zeros allowed_

---

## 3. Package Ecosystem Tests

- [ ] `POST /releases` requires `ecosystem` field (defaults to `plain` for backward compatibility? Spec says "without it, the package is in plain")
- [ ] Unknown ecosystem returns `422 validation_failed`
- [ ] Package name is `ecosystem/package` combined identifier
- [ ] `GET /exposures?ecosystem=<name>` filters by ecosystem
- [ ] Invalid ecosystem in filter returns `422 validation_failed`

---

## 4. Yanked Releases Tests

- [ ] `POST /yanks` accepts `ecosystem`, `package`, `version`, `day`
- [ ] Returns `200` with yanked record
- [ ] Yanked version returns `409 already_yanked` on repeat
- [ ] Unreleased version returns `409 unknown_release`
- [ ] Plans never upgrade to yanked versions
- [ ] Yanks persist across restarts
- [ ] `Idempotency-Key` header works for yank endpoint

---

## 5. Freezes Tests

- [ ] `POST /freezes` accepts `deployment_id`, `from`, `until`, `day`
- [ ] Returns `201` with freeze record
- [ ] Unknown deployment returns `404 not_found`
- [ ] Freeze range `[from, until]` inclusive
- [ ] No upgrades for frozen deployments on frozen days
- [ ] Freezes persist across restarts
- [ ] `Idempotency-Key` header works for freeze endpoint

---

## 6. Shared-Slot Planning Tests

- [ ] Plain upgrades each take their own slot
- [ ] wren/heron/crane upgrades of same package to same version share one slot
- [ ] Example: `heron libz` to `2.0` on `d1`, `d2`, `d3` takes **one** slot
- [ ] Plan respects `slots` limit
- [ ] Plan stops early when no more closures possible (rule 4)

---

## 7. Dashboard Tests

- [ ] `GET /dashboard` returns `200 text/html`
- [ ] No external resource loading
- [ ] All `data-testid` attributes present:
  - [ ] `dashboard-token` - text input for ops token
  - [ ] `dashboard-open` - button to read fleet
  - [ ] `dashboard-refresh` - button to refresh fleet
  - [ ] `dashboard-error` - visible when token invalid
  - [ ] `summary-day`, `summary-open-exposures`, `summary-overdue`, `summary-exploited-open`, `summary-risk`
  - [ ] `exposures-ecosystem` - select dropdown (empty + 4 ecosystems)
  - [ ] `exposures` - container for exposure rows
  - [ ] `exposure-{deployment_id}/{advisory_id}` - row containers
  - [ ] `exposure-{deployment_id}/{advisory_id}-package` - ecosystem+package text
  - [ ] `exposure-{deployment_id}/{advisory_id}-version` - version text
  - [ ] `exposure-{deployment_id}/{advisory_id}-due` - fix_by number
  - [ ] `exposure-{deployment_id}/{advisory_id}-state` - exploited/overdue/open

---

## 8. Stage 1 Compatibility

- [ ] All Stage 1 tests pass (8/8)
- [ ] Idempotency-Key handling works
- [ ] `stale_time` validation works
- [ ] `authz` on team-endpoints works
- [ ] Restart persistence works

---

## 9. Container Verification

- [ ] Container builds successfully
- [ ] `GET /health` returns `200 {"status":"ok"}`
- [ ] Container runs with `--network none` (no outbound network)
- [ ] All required files present: `Dockerfile`, `RUN.md`, `package.json`, `src/index.js`

---

## 10. Test Suite Summary

Run: `pytest test/stage_2/test_sample.py -v`

**Expected**: All tests pass  
**Pass count**: N/A (will be confirmed at runtime)  
**Fail count**: N/A (will be confirmed at runtime)

---

## Verification Command

```bash
tar -C C:/Users/mujak/.gemini/antigravity/scratch/wt-verify -cf - --exclude=.git --exclude=node_modules . | \
  ssh -o StrictHostKeyChecking=accept-new root@165.22.36.54 /root/run-verify.sh 2
```

**Expected exit code**: 0  
**Expected output fields**:
- `claimed_stage`: "2"
- `highest_contiguous`: >= 2
- `overshoot`: null
