# Exposure Stage 1

This is the Exposure tracking service for Stage 1 of the dark factory challenge.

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
- `POST /releases` - Feed: publish releases
- `POST /advisories` - Feed: create advisories
- `POST /advisories/{id}/exploited` - Feed: flag as exploited
- `GET /advisories/{id}` - Ops: get advisory
- `GET /deployments/{id}` - Team/Ops: get deployment
- `POST /deployments/{id}/scans` - Scanner: report scan
- `POST /deployments/{id}/changes` - Ops: change deployment
- `GET /exposures` - Team/Ops: list exposures
- `POST /plans` - Ops: get remediation plan
- `GET /summary` - Ops: fleet summary
- `POST /tokens` - Ops: assign new tokens
- `GET /_test/export` - Export state
- `POST /_test/import` - Import state

## State Persistence

State is persisted to `/app/state/state.json` and survives container restarts.
