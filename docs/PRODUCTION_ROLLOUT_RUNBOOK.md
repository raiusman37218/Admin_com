# CommerceOS SaaS — Production Rollout & Scale Hardening Runbook

This runbook covers the operational checklist required to deploy and run **CommerceOS** safely as a commercial multi-tenant SaaS platform.

## 1. Required Production Environment Variables

| Variable | Scope | Notes |
|---|---|---|
| `DATABASE_URL` | API / Worker | Pooled PostgreSQL URL using the **`commerce_app` (`NOBYPASSRLS`)** runtime role |
| `DATABASE_DIRECT_URL` | Migrations only | Direct owner URL used strictly for running `npm run db:migrate --workspace=@commerce-os/api` |
| `REDIS_URL` | API / Worker | Managed Redis/Valkey instance for BullMQ queues, distributed rate limiting, and SSE pub/sub |
| `AUTH_SECRET` | API | 64+ char random hex secret (`openssl rand -hex 32`) — placeholders are rejected in production |
| `ENCRYPTION_MASTER_KEY` | API / Worker | 64+ char random hex master key for AES-256-GCM envelope encryption of courier/WhatsApp/SMS secrets |
| `PLATFORM_CNAME_TARGET` | API | Custom domain CNAME target (e.g. `shops.commerceos.app`) |
| `NEXT_PUBLIC_PLATFORM_HOST` | Web | Primary SaaS dashboard hostname (e.g. `app.commerceos.app`) used by `apps/web/middleware.js` |
| `API_INTERNAL_URL` | Web | Internal URL from Next.js server to NestJS API (e.g. `http://127.0.0.1:4000`) |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | API | Optional for live SaaS card billing (Manual Bank Transfer approval works out of the box) |
| `SENTRY_DSN` | API / Worker | Error monitoring & alerting |

## 2. Database Role & Row-Level Security (`FORCE RLS`)

All 13 migrations (`0000` through `0012`) enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on every tenant-owned table.

1. Run schema migrations with the privileged migration role:
   ```bash
   npm run db:migrate --workspace=@commerce-os/api
   ```
2. Ensure the application runtime role (`commerce_app`) has `NOSUPERUSER NOBYPASSRLS` so PostgreSQL physically rejects any query missing `SET LOCAL app.workspace_id`.
3. Verify RLS enforcement + zero cross-tenant leakage anytime with:
   ```bash
   node scripts/verify-production-readiness.mjs
   ```

## 3. Custom White-Label Brand Domains

1. Configure **Cloudflare for SaaS** (or wildcard TLS reverse proxy) pointing custom hostnames (`CNAME -> shops.commerceos.app`) to the Next.js edge/origin server.
2. Brands configure their domain inside **Settings -> Brand & White-Label**, add the generated `_commerceos.<domain>` TXT record or CNAME record, and click **Verify Custom Domain DNS**.
3. `apps/web/middleware.js` automatically resolves incoming custom `Host` headers via `GET /api/v1/public/resolve-host` and rewrites root requests cleanly to `/store/[storeSlug]`.

## 4. Health Probes & Automated Backups

- **API Liveness:** `GET /api/v1/health` (HTTP `200`)
- **API Readiness (DB Check):** `GET /api/v1/health/ready` (HTTP `200` healthy / `503` degraded)
- **Web Liveness:** `GET /api/health` (HTTP `200`)
- **Daily Encrypted Backups:** Schedule automated `pg_dump --format=custom` encrypted to Cloudflare R2 / S3 with monthly staging restore drills.
