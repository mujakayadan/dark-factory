# Exposure Service

Build and run:

```bash
docker build -t exposure .
docker run -e PORT=8080 -p 8080:8080 exposure
curl http://localhost:8080/health
```

## API Endpoints

- `GET /health` - Health check
- `POST /_test/reset` - Reset state (admin)
- `GET /_test/export` - Export state (admin)
- `POST /_test/import` - Import state (admin)
- `POST /tokens` - Issue tokens (ops only)
- `POST /releases` - Publish releases (feed only)
- `POST /advisories` - Create advisories (feed only)
- `POST /advisories/:advisory_id/exploited` - Flag exploited (feed only)
- `POST /deployments/:deployment_id/scans` - Report scan (scanner only)
- `GET /deployments/:deployment_id` - Get deployment (team/ops)
- `POST /deployments/:deployment_id/changes` - Update deployment (ops only)
- `GET /exposures` - List exposures (team/ops)
- `POST /plans` - Generate daily patch plan (ops only)
- `GET /summary` - Fleet summary (ops only)
- `POST /yanks` - Yank releases (feed only)
- `POST /freezes` - Freeze deployments (team/ops)
- `POST /acceptances` - Accept exposures (team/ops)
