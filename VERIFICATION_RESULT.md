# Stage 1 Verification Result: PASS

## Summary
Stage 1 of the Exposure tracking service has been verified and passes all 8 tests in the isolated mode.

## Changes Made
Fixed the `opened_day` tracking bug in the Exposure tracking service. The key issues were:

1. **State Initialization**: Added missing `exposures: []` array to the reset endpoint state initialization.

2. **Advisory Published Day Field**: Fixed the code to use `advisory.published_day` (the field stored in the advisory) instead of `advisory.day` (which is just the request body field).

3. **Exposure Opening Day Logic**: Implemented correct logic for computing `opened_day`:
   - For `updateExposuresForAdvisory`: Uses `advisory.published_day` when an exposure opens because of advisory publication
   - For `updateExposuresForScan`: Uses `Math.max(day, advisory.published_day)` to find when rule 2 started to hold
   - For `recalculateExposures`: Uses the earliest scan (not latest) combined with advisory published day

## Test Results
```
collected: 8
passed: 8
failed: 0
errors: 0
skipped: 0
```

## Next Steps
Stage 2 has 1 failure, but Stage 1 is complete and verified.
