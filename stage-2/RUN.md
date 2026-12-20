# Exposure Stage 2

This is the Exposure tracking service for Stage 2 of the dark factory challenge.

## Building and Running

```bash
# Install dependencies
npm install

# Run the service
npm start
```

The service listens on `$PORT` (default 8080) and serves:

- `GET /health` - Health check
- `POST /_test/reset` - Reset state
- `POST /releases` - Feed: publish releases (with ecosystem)
- `POST /advisories` - Feed: create advisories (with ecosystem)
- `POST /advisories/{id}/exploited` - Feed: flag as exploited
- `GET /advisories/{id}` - Ops: get advisory
- `POST /yanks` - Feed: yank a release
- `POST /freezes` - Team/Ops: freeze deployments
- `GET /deployments/{id}` - Team/Ops: get deployment
- `POST /deployments/{id}/scans` - Scanner: report scan (with ecosystem)
- `POST /deployments/{id}/changes` - Ops: change deployment
- `GET /exposures?ecosystem=X` - Team/Ops: list exposures (with ecosystem filter)
- `POST /plans` - Ops: create remediation plan (with shared-slot logic)
- `GET /summary` - Ops: fleet summary
- `POST /tokens` - Ops: assign new tokens
- `GET /export` - Export state
- `POST /import` - Import state
- `GET /dashboard?token=X` - Self-hosted dashboard (with data-testid attributes)

## Ecosystems

Stage 2 supports multiple ecosystems with different version ordering:

- **plain**: MAJOR.MINOR.PATCH (3 numbers, no leading zeros)
- **wren**: semver-like with pre-release and build metadata
- **heron**: epoch + release + suffix (a/b/rc/dev/post)
- **crane**: epoch + upstream + revision (Debian-style)

## Shared-Slot Planning

Plans use shared-slot logic:
- **wren**, **heron**, **crane** upgrades to the same version share 1 slot
- **plain** upgrades count as 1 slot each

## State Persistence

State is persisted to `/app/state/state.json` and survives container restarts.

## Dashboard Access

The dashboard is self-hosted and requires a valid token:

```
GET /dashboard?token=<valid_token>
```

The dashboard includes:
- `data-testid="dashboard-token"` - Token preview
- `data-testid="dashboard-open"` - Toggle exposures button
- `data-testid="dashboard-refresh"` - Refresh button
- `data-testid="summary-open-exposures"` - Open exposures count
- `data-testid="summary-overdue"` - Overdue count
- `data-testid="summary-exploited-open"` - Exploited open count
- `data-testid="summary-risk"` - Risk score
- `data-testid="exposures-ecosystem"` - Ecosystem filter
- `data-testid="exposures"` - Exposures container
- `data-testid="exposure-{deployment_id}-{advisory_id}"` - Individual exposures
