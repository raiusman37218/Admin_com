# CommerceOS — Standalone Multi-Tenant E-Commerce & ERP Platform

Independent, multi-tenant, multi-store, multi-currency E-Commerce Operations & ERP platform:

- **Frontend (`apps/web`)**: Next.js 15 / React 19 Admin Dashboard with modular operational workspaces (Catalog, Orders, Inventory & Manufacturing, Customers & CRM, COD Verification, Courier Operations, Returns/RMA, Finance & Reconciliation, 11-Report Analytics, Settings, Guided Onboarding, TOTP 2FA, SSE Live Notifications) and same-origin API proxy (`/api/v1/*`).
- **Backend API (`apps/api`)**: NestJS v11 running on **Fastify v5** + **Drizzle ORM** + **PostgreSQL 17 (`ENABLE` + `FORCE ROW LEVEL SECURITY`)** + **AES-256-GCM envelope encryption** + **Cloudflare R2** + **Server-Sent Events (SSE)** + Pino structured logging & Sentry/webhook error reporting.
- **Background Worker (`apps/worker`)**: Separately deployable **BullMQ** worker backed by **Valkey / Redis** handling scheduled PostEx courier tracking sweeps, `shipment_events` persistence, SSRF-safe outbound plugin webhooks, transactional SMTP email, nightly maintenance cleanup, and loopback `/health` + `/ready` probes.
- **Shared Contracts (`packages/shared`)**: Canonical RBAC permissions, minor-unit money math, order lifecycle state machine, CSV injection-safe utilities, PostgreSQL URL normalization, courier adapter interfaces, and observability helpers.

---

## Local Development

1. **Copy environment template:**
   ```bash
   cp .env.example .env
   ```
2. **Start local PostgreSQL 17 & Valkey (optional if using Neon + cloud Redis):**
   ```bash
   docker compose -f docker-compose.dev.yml up -d
   ```
3. **Install dependencies across all workspaces:**
   ```bash
   npm install
   ```
4. **Build shared package, check/apply migrations & seed demo workspace:**
   ```bash
   npm run build:shared
   npm run db:migrate:status
   npm run db:migrate
   npm run db:seed
   ```
5. **Start API, Worker, and Admin Web Dashboard:**
   ```bash
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```
   Open `http://localhost:3000`.

---

## Quality Assurance & Operations Commands

```bash
# Build all 4 workspaces
npm run build

# Run unit & Next.js proxy tests (shared, api, worker, web)
npm test

# Run live PostgreSQL + Fastify integration suites (tenant/store RLS, 2FA/security, concurrency, finance, perf)
npm run test:integration

# Production readiness utilities
npm run db:provision-role -- --dry-run
npm run db:migrate:check
npm run ops:check-env -- --env-file=.env --check-db
npm run ops:smoke -- --base-url=https://app.yourdomain.com --require-https
```

---

## Production Deployment

See the full Phase 7 guide in [`docs/engineering/PRODUCTION_READINESS.md`](file:///d:/admin_com/docs/engineering/PRODUCTION_READINESS.md) covering:
- Provisioning a non-superuser, `NOBYPASSRLS` runtime role (`commerce_app`)
- Hardened Docker images & `docker-compose.yml` (with optional `--profile tls` Caddy HTTPS proxy or Nginx config in `deploy/nginx/commerceos.conf`)
- Zero-downtime migration workflow, automated encrypted `pg_dump` backups, verified staging restore drills, and CI/CD (`.github/workflows/ci.yml` + manual `release.yml`)
