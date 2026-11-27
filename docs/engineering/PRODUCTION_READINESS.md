# CommerceOS — Phase 7 Production Readiness & Operations Runbook

**Platform Scope:** Standalone Multi-Tenant E-Commerce & ERP Platform (`packages/shared`, `apps/api`, `apps/worker`, `apps/web`)  
**Stack:** Node.js 22 · Next.js 15.5 · NestJS 11 / Fastify 5 · Drizzle ORM · PostgreSQL 17 · Valkey 8 / BullMQ 5 · Cloudflare R2 · Nodemailer · Pino  

> **Deployment Guardrail:** No automatic deployment is configured. Releases and production infrastructure changes require explicit operator trigger (`workflow_dispatch` or manual Compose deploy).

---

## 1. Production Environment Configuration (`NODE_ENV=production`)

All environment variables are documented in [`.env.example`](file:///d:/admin_com/.env.example).

1. Generate cryptographic secrets (32 random bytes = 64 hex characters each):
   ```bash
   node -e "console.log('AUTH_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
   node -e "console.log('ENCRYPTION_MASTER_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
   node -e "console.log('VALKEY_PASSWORD=' + require('crypto').randomBytes(24).toString('hex'))"
   ```
2. `EnvSchema` in [`env.ts`](file:///d:/admin_com/apps/api/src/config/env.ts) and [`worker-handlers.ts`](file:///d:/admin_com/apps/worker/src/processors/worker-handlers.ts) reject startup when `NODE_ENV=production` and `AUTH_SECRET` or `ENCRYPTION_MASTER_KEY` is missing, under 32 characters, low-entropy, or matches template/dev markers via [`isPlaceholderSecret()`](file:///d:/admin_com/packages/shared/src/observability.ts).
3. Run the preflight validator before starting or updating production containers:
   ```bash
   npm run build:shared
   npm run ops:check-env -- --env-file=.env --check-db
   ```
   [`validate-prod-env.mjs`](file:///d:/admin_com/scripts/ops/validate-prod-env.mjs) verifies production secrets, HTTPS origins, role separation (`DATABASE_URL` != `DATABASE_ADMIN_URL`), Valkey authentication, R2/SMTP completeness, Sentry DSN format, and live `pg_roles` (`NOSUPERUSER`, `NOBYPASSRLS`).

---

## 2. Database Deployment & `NOBYPASSRLS` Role Separation

CommerceOS enforces PostgreSQL `ENABLE` + `FORCE ROW LEVEL SECURITY` across all 60 application tables (including `workspaces`, `users`, `sessions`, `auth_challenges`).

### 2.1 Role Separation Model
- **`DATABASE_ADMIN_URL` (`commerce_admin` / Neon owner):** Used **only** by CLI migrations (`npm run db:migrate:prod`) and backup/restore scripts (`backup-postgres.sh`, `restore-postgres.sh`).
- **`DATABASE_URL` (`commerce_app`):** Used by runtime `api` and `worker`. Must be `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`.

### 2.2 Provisioning the Runtime Role
- **Self-Hosted PostgreSQL (Docker Compose):** [`docker-compose.yml`](file:///d:/admin_com/docker-compose.yml) mounts [`docker-init-roles.sh`](file:///d:/admin_com/scripts/db/docker-init-roles.sh) into `/docker-entrypoint-initdb.d/` to create `POSTGRES_APP_USER` (`commerce_app`, `NOBYPASSRLS`) and configure `ALTER DEFAULT PRIVILEGES`.
- **Managed PostgreSQL (Neon / RDS / Railway / Existing Instance):**
  ```bash
  # Dry-run inspection (safe, zero DB writes):
  npm run db:provision-role -- --dry-run

  # Create/update commerce_app (requires DATABASE_ADMIN_URL and POSTGRES_APP_PASSWORD):
  POSTGRES_APP_USER=commerce_app POSTGRES_APP_PASSWORD="<strong-password>" npm run db:provision-role
  ```
  Then point `DATABASE_URL` at the `commerce_app` connection string (for Neon pooler hosts, [`normalizePgUrl`](file:///d:/admin_com/packages/shared/src/pg-connection.ts) strips `channel_binding=require`, sets `ssl: "require"`, and sets `prepare: false` on `-pooler.` hosts automatically).
- **Live Verification:** Query `GET /api/v1/system-health` -> `security.rowLevelSecurity === "enforced"` and `services.rls.bypassRls === false`.

---

## 3. Database Migration & Rollback Strategy

### 3.1 Migration Runner Hardening ([`run-migrations.ts`](file:///d:/admin_com/apps/api/src/db/run-migrations.ts))
- Acquires PostgreSQL session advisory lock `72839104` so concurrent container replicas never race on schema changes.
- Rewrites Neon `-pooler.` URLs to direct endpoints when running DDL.
- Executes each `.sql` migration file in a single ACID transaction with its SHA-256 checksum recorded in `_commerce_os_migrations`.
- Verifies/grants `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE, SELECT` on sequences, and `EXECUTE` on functions to `DATABASE_APP_ROLE` (`commerce_app`).
- Supports non-mutating CI/ops verification:
  ```bash
  npm run db:migrate:status
  npm run db:migrate:check   # Exits code 2 if any migration is pending or has checksum drift
  ```

### 3.2 Zero-Downtime Deployment Sequence
1. **Expand-first DDL:** Additive columns (`NULL` or `DEFAULT`), new tables, and `CREATE INDEX CONCURRENTLY` are safe ahead of app rollout. Defer column drops or type narrowing until after old containers stop.
2. **Pre-deploy backup:** Run `./scripts/ops/backup-postgres.sh` before any production migration.
3. **Migrate once:** Execute `docker compose run --rm migrate` (or rely on the `migrate` init service in `docker-compose.yml` which completes before `api` and `worker` start).
4. **Roll out application containers:** Deploy new `api`, `worker`, and `web` images after `migrate` finishes.

---

## 4. Redis / Valkey Deployment

- Pinned image in [`docker-compose.yml`](file:///d:/admin_com/docker-compose.yml): `valkey/valkey:8.0.2-alpine3.21`.
- Configured with `--requirepass "$VALKEY_PASSWORD"`, `--appendonly yes`, `--appendfsync everysec`, `--maxmemory 256mb`, and `--maxmemory-policy noeviction` (`noeviction` is required for BullMQ job metadata integrity).
- Set `REDIS_URL=rediss://:password@host:6380` when connecting to external managed Redis/Valkey over TLS.

---

## 5. Containerized Deployment (API, Worker & Next.js Web)

All three application images ([`apps/api/Dockerfile`](file:///d:/admin_com/apps/api/Dockerfile), [`apps/worker/Dockerfile`](file:///d:/admin_com/apps/worker/Dockerfile), [`apps/web/Dockerfile`](file:///d:/admin_com/apps/web/Dockerfile)) plus [`.dockerignore`](file:///d:/admin_com/.dockerignore) enforce:
- Pinned base image `node:22.14.0-alpine3.21`.
- Reproducible lockfile installs via `npm ci`.
- Multi-stage pruning (`npm prune --omit=dev`) and removal of `*.test.*`, `*.spec.*`, `*.map`, and integration specs.
- `/sbin/tini` as PID 1 for proper signal forwarding (`SIGTERM` -> graceful Fastify / BullMQ / HTTP drain).
- Dedicated unprivileged runtime user `appuser:appgroup` (`--chown=appuser:appgroup`).
- `no-new-privileges:true`, container CPU/memory limits, and `json-file` log rotation (`20m` x `5`).
- **Port Isolation:** `postgres`, `valkey`, `api` (`4000`), and `worker` (`4001`) stay on the private Docker `internal` network. Only `web` (`127.0.0.1:3000`, proxying `/api/v1/*` via [`route.js`](file:///d:/admin_com/apps/web/app/api/v1/[...path]/route.js)) or the TLS reverse proxy (`80`/`443`) is exposed.

---

## 6. Object Storage (Cloudflare R2)

1. Create a private Cloudflare R2 bucket (`commerce-os-media`) with a custom domain (`https://media.yourdomain.com`).
2. Configure bucket CORS to allow `PUT` and `GET` only from `https://app.yourdomain.com` with headers `Content-Type` and `Content-Length`.
3. Create scoped R2 Object Read & Write API tokens (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_PUBLIC_BASE_URL`).
4. Direct browser uploads use 300-second presigned `PUT` URLs scoped to `workspaces/{workspaceId}/stores/{storeId}/...` with `MAX_UPLOAD_MB` enforcement; server uploads verify magic bytes (JPEG, PNG, WEBP, AVIF `ftypavif`/`ftypavis`).

---

## 7. Transactional Email (SMTP)

1. Configure `SMTP_HOST`, `SMTP_PORT` (`587` STARTTLS or `465` with `SMTP_SECURE=true`), `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`.
2. Publish DNS SPF, DKIM, and DMARC records for the sending domain (`yourdomain.com`).
3. Verify delivery by triggering a test team invitation or password reset and checking worker Pino logs (`template: "team_invitation"` / `"password_reset"`).

---

## 8. Domain, HTTPS & Reverse Proxy

1. **Docker Compose Built-in Caddy (`--profile tls`):** Uses [`deploy/caddy/Caddyfile`](file:///d:/admin_com/deploy/caddy/Caddyfile) for automatic Let's Encrypt HTTPS, HSTS, security headers, and unbuffered SSE (`flush_interval -1` on `/api/v1/stream`):
   ```bash
   DOMAIN_NAME=app.yourdomain.com ACME_EMAIL=ops@yourdomain.com docker compose --profile tls up -d
   ```
2. **Host Nginx:** Copy [`deploy/nginx/commerceos.conf`](file:///d:/admin_com/deploy/nginx/commerceos.conf), configure TLS certificates, keep `proxy_buffering off` and `proxy_read_timeout 3600s` on `location = /api/v1/stream`, and forward to `127.0.0.1:3000`.
3. **Cloudflare Proxy:** Enable SSL **Full (strict)**, keep `TRUST_PROXY=true` in API, set `COOKIE_DOMAIN=.yourdomain.com` only if sharing across subdomains (leave blank otherwise for stricter host-only cookies), and ensure Cloudflare does not cache `/api/*`.
4. **Next.js Security Headers ([`next.config.mjs`](file:///d:/admin_com/apps/web/next.config.mjs)):** Emits `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security` (when `NODE_ENV=production` and `DISABLE_HSTS !== "true"`).

---

## 9. Health Checks, Structured Logging & Error Monitoring

### 9.1 Probes
| Component | Endpoint | Purpose | Success Condition |
|---|---|---|---|
| **Web (`apps/web`)** | `GET /api/health` | Container liveness | HTTP `200`, `{ status: "ok", service: "commerce-os-web" }` |
| **API (`apps/api`)** | `GET /api/v1/health/live` | Docker restart liveness (zero external I/O) | HTTP `200`, `{ status: "ok" }` |
| **API (`apps/api`)** | `GET /api/v1/health` | DB-backed health check | HTTP `200` (`503` if PostgreSQL unreachable) |
| **API (`apps/api`)** | `GET /api/v1/health/ready` | Load balancer / Compose `service_healthy` | HTTP `200` (`503` if PostgreSQL unreachable; Redis fallback allowed) |
| **API Admin Diagnostics** | `GET /api/v1/system-health` | Authenticated infrastructure & RLS audit (`settings:read`) | HTTP `200`, checks `postgresql`, `redis`, `r2`, `queues`, `smtp`, `rls`, `observability` |
| **Worker (`apps/worker`)** | `GET http://127.0.0.1:4001/health` | Worker process liveness | HTTP `200`, `{ status: "ok", concurrency, queues }` |
| **Worker (`apps/worker`)** | `GET http://127.0.0.1:4001/ready` | Worker Postgres + Redis + drain readiness | HTTP `200` (`503` if DB/Redis offline or shutting down) |

### 9.2 Logging & Exception Alerting
- Both API (`main.ts` + `http-exception.filter.ts`) and Worker (`main.ts`) emit structured Pino JSON logs with `service`, `env`, `release` (`APP_RELEASE`), `X-Request-Id` correlation, `durationMs`, and redaction of credentials (`authorization`, `cookie`, `password`, `apiToken`, `apiSecret`, `accessToken`, `smtpPass`, `totp`).
- Configure `SENTRY_DSN` and/or `ERROR_ALERT_WEBHOOK_URL` so [`createErrorReporter`](file:///d:/admin_com/packages/shared/src/observability.ts) forwards API `5xx` errors, exhausted BullMQ job failures (`attemptsMade >= maxAttempts`), `unhandledRejection`, and `uncaughtException` events without introducing heavy runtime dependencies.

---

## 10. CI/CD Pipelines

- **[`.github/workflows/ci.yml`](file:///d:/admin_com/.github/workflows/ci.yml):** Runs on push (`main`, `feat/**`) and pull requests:
  1. `build-and-unit`: `npm ci`, `npm run build` across all 4 workspaces, `npm test` (`55` unit/proxy tests).
  2. `integration-postgres`: Boots `postgres:17.4` + `valkey:8.0.2`, provisions `commerce_app` (`NOBYPASSRLS`), runs `db:migrate`, `db:migrate:check`, and executes `npm run test:integration` (`17` suites) under `commerce_app`.
  3. `docker-build-verify`: Validates container builds for `api`, `worker`, and `web` (`push: false`).
- **[`.github/workflows/release.yml`](file:///d:/admin_com/.github/workflows/release.yml):** Manual `workflow_dispatch` only — builds, tests, pushes tagged images to `ghcr.io` upon explicit operator launch, and can execute `smoke-test.mjs --require-https`.

---

## 11. Backups, Restore Verification & Rollback Procedures

### 11.1 Automated Encrypted Backups
Run daily via host `cron` or systemd timer (in addition to managed provider PITR snapshots on Neon/RDS):
```bash
DATABASE_ADMIN_URL="postgresql://..." \
BACKUP_ENCRYPTION_KEY="<strong-passphrase>" \
BACKUP_S3_URI="s3://commerce-os-backups/postgres" \
BACKUP_S3_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com" \
./scripts/ops/backup-postgres.sh
```
Produces compressed `pg_dump --format=custom`, optional OpenSSL AES-256-CBC PBKDF2 `.enc` encryption, `.sha256` checksum manifest, optional R2 offload, and local retention pruning (`BACKUP_RETENTION_DAYS=30`).

### 11.2 Staging Restore Drill (Monthly Verification)
[`restore-postgres.sh`](file:///d:/admin_com/scripts/ops/restore-postgres.sh) enforces explicit target DB confirmation (`--confirm-db-name`), verifies SHA-256 integrity, decrypts, restores inside a single transaction, runs `ANALYZE`, and asserts `_commerce_os_migrations` and `FORCE RLS` table counts:
```bash
BACKUP_ENCRYPTION_KEY="<strong-passphrase>" \
./scripts/ops/restore-postgres.sh \
  --backup-file=./backups/postgres/commerceos_commerce_os_20261121T120000Z.dump.enc \
  --target-db-url="postgresql://commerce_admin:pass@staging-pg:5432/commerce_os_staging" \
  --confirm-db-name="commerce_os_staging"
```

### 11.3 Rollback Playbook
1. **Application Rollback (no destructive DDL):** Re-pin `IMAGE_TAG` to the previous known-good immutable tag and run `docker compose up -d --no-deps api worker web`.
2. **Database Rollback (bad release with incompatible data/schema):**
   - Stop `api` and `worker` (`docker compose stop api worker`) to quiesce writes.
   - Provision a fresh database (or trigger Neon/RDS PITR branch restore to the pre-migration timestamp) and restore via `restore-postgres.sh` into a verification DB first.
   - Swap `DATABASE_URL` / `DATABASE_ADMIN_URL` or promote the restored PITR branch, roll back application image tags, and run `npm run ops:smoke`.

---

## 12. Post-Deploy Production Smoke Test Checklist

Run after every release:
```bash
SMOKE_API_KEY="<admin-key-with-settings-read>" \
  node scripts/ops/smoke-test.mjs --base-url="https://app.yourdomain.com" --require-https
```
Verify:
- [ ] `GET /api/health` -> `200` + security headers (`nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`)
- [ ] `GET /api/v1/health` & `/api/v1/health/ready` -> `200` (`database: "ok"`)
- [ ] Unauthenticated `GET /api/v1/orders` -> `401`; forged cross-origin `POST /api/v1/auth/logout` -> `403`
- [ ] Authenticated `GET /api/v1/system-health` -> PostgreSQL `ok`, Redis `ok`, R2 `ok`, Queues `ok`, SMTP configured, `security.rowLevelSecurity === "enforced"`
- [ ] `GET /api/v1/stream` -> `200`, `content-type: text/event-stream`, `x-accel-buffering: no`
- [ ] Worker health -> `http://127.0.0.1:4001/ready` returns `200` inside `worker` container
- [ ] Manual functional spot check: login (with TOTP 2FA if enabled), upload 1 test image to R2, trigger 1 SMTP email, verify PostEx tracking/webhook or manual booking event renders in dashboard
