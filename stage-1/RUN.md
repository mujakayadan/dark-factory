# Exposure Service - Stage 1

A lightweight HTTP service for tracking software exposures to security advisories.

## Build

```bash
docker build -t exposure:stage-1 .
```

## Run

```bash
docker run -e PORT=8080 -p 8080:8080 --network none exposure:stage-1
```

## Health Check

```bash
curl http://localhost:8080/health
# Expected: {"status": "ok"}
```

## Endpoints

- `GET /health` - Health check
- `POST /_test/reset` - Reset state (for testing)
- `POST /_test/export` - Export state
- `POST /_test/import` - Import state
- `POST /tokens` - Token management (ops only)
- `POST /releases` - Publish releases (feed only)
- `POST /advisories` - Create advisories (feed only)
- `POST /advisories/{id}/exploited` - Flag exploited (feed only)
- `POST /deployments/{id}/scans` - Report scans (scanner only)
- `GET /deployments/{id}` - Get deployment (team/ops)
- `POST /deployments/{id}/changes` - Update deployment (ops only)
- `POST /yanks` - Yank releases (feed only)
- `POST /freezes` - Set freezes (team/ops)
- `POST /acceptances` - Accept risk (team/ops)
- `GET /exposures` - List exposures (team/ops)
- `POST /plans` - Generate plan (ops only)
- `GET /summary` - Fleet summary (ops only)
- `GET /dashboard` - Web dashboard (no auth)

## API Documentation

See `challenges/exposure/spec/stage-1.md` for full API specification.