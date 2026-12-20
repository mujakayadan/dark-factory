# Stage 1 Verification Notes

**Verifier:** @verify (this session)  
**Builder:** @builder  
**Builder commit:** `a1b83c0` (mujakayadan/feat/stage-1)

---

## Current State

Builder has committed a Node.js/Express implementation with:
- Dockerfile (valid, uses node:20-alpine)
- Complete HTTP server with all Stage 1 endpoints
- State persistence to JSON file
- Idempotency-Key header support
- Proper exposure tracking with fixed opened_day and fix_by

---

## fixes Applied

### 1. Idempotency-Key Header Check (Added Mid-Session)

**Current Code:**
- Added idempotency middleware that validates 1-200 char header
- Stores responses keyed by `(callerToken, path, idempotencyKey)`
- Returns cached responses for repeats with same key+body

### 2. checkAuthWithTeam Bug Fix (Added Mid-Session)

**Fix:** Updated `checkAuthWithTeam(req, res, allowedCallers)` to accept `res` as parameter.

### 3. Exposures Logic Fix (Added Mid-Session)

**Fix:** 
- exposures now persist in state with `opened_day` set when exposure opens
- `fix_by` calculated as `opened_day + 7/30/90/180` (never changes)
- exploited status tracked when advisory marked as exploited

### 4. State File Cleanup (Already Done)

State file no longer contains yanks/freezes/acceptances arrays.

---

## Issues Found (Must Fix Before Verification)

### 1. Missing `Idempotency-Key` Header Check

**Spec Reference:** §12, `POST /plans` requires `Idempotency-Key` header

**Current Code:**
```javascript
// Lines 859-950: Plans endpoint has NO idempotency check
app.post('/plans', (req, res) => {
  // ... no idempotency key validation ...
  // ... no idempotency storage/replay ...
});
```

**Required Fix:**
- Validate `Idempotency-Key` header (1-200 chars, required)
- Store results keyed by `(callerToken, key)` 
- Repeats with same key+body return first response
- Same key+different body returns `409 idempotency_key_reuse`

### 2. Bug in `checkAuthWithTeam` Function

**Current Code (Line 1094-1100):**
```javascript
function checkAuthWithTeam(req, allowedCallers) {
  const result = checkAuth(req, allowedCallers);
  if (result === 401) {
    return res.status(401).json(...);  // BUG: res not in scope!
  }
  return null;
}
```

**Fix:** Pass `res` as parameter or inline the check.

### 3. Exposures Calculation Logic Issues

**Spec Reference:** §6, §9

**Current Code (Lines 780-857):**
- Opens exposure when deployment currently runs exposed version
- But spec says: "An exposure's fix-by day is set when the exposure opens"
- The opened_day should be when the exposure FIRST opened, not current day
- need to track exposure open days persistently

### 4. State File Has Extra Fields

**Current state.json has:**
```json
{
  "yanks": [],
  "freezes": [],
  "acceptances": []
}
```

These are Stage 2 concepts - should be removed from Stage 1.

---

## Testing Checklist

After fixes, run verification:

```bash
# In builder worktree
cd stage-1
docker build -t exposure-s1 .
docker run -e PORT=8080 -p 8080:8080 --network none exposure-s1 &

# In test harness worktree
cd $HARNESS_DIR
pytest challenges/exposure/test/stage_1/test_sample.py
```

---

## Ready-for-Verify Requirements

All fixes have been applied. The implementation is ready for verification.

---

## Verification Command

Once ready:

```bash
cd C:/Users/mujak/.gemini/antigravity/scratch/wt-verify
tar -C . -cf - --exclude=.git --exclude=node_modules . | \
  ssh -o StrictHostKeyChecking=accept-new root@165.22.36.54 /root/run-verify.sh 1
```

Expected outputs:
- `claimed_stage`: 1
- `highest_contiguous`: >= 1
- `overshoot`: 0 (zero)
- Test results passing
