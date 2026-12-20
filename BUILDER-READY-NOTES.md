# Stage 1 Verification Notes

**Verifier:** @verify (this session)  
**Builder:** @builder  
**Builder commit:** `e3aff01` (mujakayadan/feat/stage-1)

---

## Current State

Builder has committed a Node.js/Express implementation with:
- Dockerfile (valid, uses node:20-alpine)
- Basic server structure with most endpoints implemented
- State persistence to JSON file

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

Before @verify can verify, @builder must:

1. Add `Idempotency-Key` header validation and replay logic to `/plans`
2. Fix `checkAuthWithTeam` to properly handle 401 responses
3. Fix exposure open day tracking (persist opened_day per exposure)
4. Remove Stage 2-specific fields from state.json
5. Ensure all error responses match spec format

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
