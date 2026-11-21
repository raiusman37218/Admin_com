# CommerceOS — Standalone Multi-Tenant E-Commerce Management Platform

Production-ready, Supabase-free, multi-tenant SaaS platform built on **Option B (Balanced Modular Monolith + Dedicated Worker)**:

- **Frontend (`apps/web`)**: Next.js 15 / React 19 Admin Dashboard (public storefront completely removed; opens directly into workspace authentication & management, Workspace/Store Switcher, Channels & API Keys Hub, SSE live stream).
- **Backend API (`apps/api`)**: NestJS v11 running on **Fastify v5** + **Drizzle ORM** + **PostgreSQL 17 (with native Row-Level Security)** + **AES-256-GCM envelope encryption** + **Cloudflare R2** + **Server-Sent Events (SSE)**.
- **Background Worker (`apps/worker`)**: Separately deployable **BullMQ** worker backed by **Valkey / Redis** handling scheduled courier tracking sync, Shopify/WooCommerce webhooks & syncs, SSRF-safe outbound plugin webhooks, transactional email, and nightly retention maintenance.
- **Shared Contracts (`packages/shared`)**: Granular RBAC permissions (6 tiers + custom roles), currency-agnostic minor-unit math, `CommercePlatformAdapter` (`Native`, `Shopify`, `WooCommerce`, `Custom Headless`), and `CourierProviderAdapter` (`PostEx`, `Manual`, extensible).

---

## Local Development

1. **Copy environment template:**
   ```bash
   cp .env.example .env
   ```
2. **Start PostgreSQL 17 & Valkey (Redis):**
   ```bash
   docker compose -f docker-compose.dev.yml up -d
   ```
3. **Install dependencies across all workspaces:**
   ```bash
   npm install
   ```
4. **Generate/apply database migrations (including PostgreSQL RLS policies, triggers & views) and seed demo workspace:**
   ```bash
   npm run db:generate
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

## Optional: One-Time Legacy Supabase Data Import

If migrating historical data from an existing Supabase PostgreSQL database into Tenant #1:
```bash
LEGACY_SUPABASE_DB_URL="postgresql://..." DATABASE_ADMIN_URL="postgresql://..." DRY_RUN=true npm run db:migrate-legacy
# Verify checksums, then run with DRY_RUN=false
```

---

## Production Deployment (Hetzner + Coolify + Cloudflare)

1. Provision a Hetzner CX33 (4 vCPU / 8 GB RAM) running Coolify (or scale to 2× nodes separating Postgres/Valkey over Hetzner Private Network).
2. Point your Coolify Docker Compose deployment to `docker-compose.yml`.
3. Configure environment variables from `.env.example` (strong 64-hex `AUTH_SECRET` and `ENCRYPTION_MASTER_KEY`, plus Cloudflare R2 bucket credentials).
4. Place Cloudflare in front for DNS, SSL, WAF, edge DDoS protection, and `$0` egress R2 public media delivery.
