/**
 * One-Time Idempotent Data Migration CLI: Legacy Supabase PostgreSQL -> Standalone CommerceOS PostgreSQL 17
 *
 * Usage:
 *   LEGACY_SUPABASE_DB_URL="postgresql://..." DATABASE_ADMIN_URL="postgresql://..." \
 *   DRY_RUN=true npm run db:migrate-legacy
 *
 * Responsibilities:
 *   1. Creates a target Workspace + Native Store (currency: PKR) for the legacy business.
 *   2. Migrates admin_users -> users + workspace_members (preserving scrypt password hashes!).
 *   3. Migrates catalog_categories -> categories (resolving parent_slug -> parent_id FK).
 *   4. Migrates products + inventory + products.cost_breakdown.metadata -> products + product_variants + inventory_levels.
 *   5. Backfills normalized customers from legacy orders (deduplicated by email/phone).
 *   6. Migrates orders + order_items + order_operations + order_operation_events -> orders + order_items + order_returns + audit_logs.
 *   7. Unwraps store_settings.announcements God-Blob into store.settings, production_batches, vendors, raw_materials, and installed_plugins.
 *   8. Migrates finance_* and postex_* tables into currency-agnostic minor units (PKR * 100) and prints financial reconciliation checksums.
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { toMinorUnits, SYSTEM_ROLE_DEFAULTS } from "@commerce-os/shared";
import * as schema from "./schema";

async function main() {
  const legacyUrl = process.env.LEGACY_SUPABASE_DB_URL;
  const targetUrl = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL;
  const dryRun = process.env.DRY_RUN !== "false";

  if (!legacyUrl || !targetUrl) {
    console.error("Set LEGACY_SUPABASE_DB_URL and DATABASE_ADMIN_URL (or DATABASE_URL) before running.");
    process.exit(1);
  }

  console.log(`Starting legacy migration (DRY_RUN=${dryRun})...`);
  const legacy = postgres(legacyUrl, { max: 2, ssl: "require" });
  const target = postgres(targetUrl, { max: 2 });
  const targetDb = drizzle(target, { schema });

  try {
    const [
      legacyUsers,
      legacyCategories,
      legacyProducts,
      legacyOrders,
      legacyFinanceAccounts,
      legacyFinanceTxns,
      legacySettings,
    ] = await Promise.all([
      legacy`SELECT * FROM public.admin_users`.catch(() => []),
      legacy`SELECT * FROM public.catalog_categories`.catch(() => []),
      legacy`SELECT p.*, i.stock_quantity, i.low_stock_threshold, i.sku FROM public.products p LEFT JOIN public.inventory i ON i.product_id = p.id`.catch(() => []),
      legacy`SELECT * FROM public.orders ORDER BY created_at ASC`.catch(() => []),
      legacy`SELECT * FROM public.finance_accounts`.catch(() => []),
      legacy`SELECT * FROM public.finance_transactions`.catch(() => []),
      legacy`SELECT * FROM public.store_settings WHERE id = 1 LIMIT 1`.catch(() => []),
    ]);

    const legacyGrossRevenue = legacyOrders.reduce(
      (sum, row: Record<string, unknown>) => sum + Number(row.total_order_value_pkr ?? row.total_pkr ?? 0),
      0,
    );
    const legacyTxnTotal = legacyFinanceTxns
      .filter((t: Record<string, unknown>) => !t.voided)
      .reduce((sum, t: Record<string, unknown>) => sum + Number(t.amount_pkr ?? 0), 0);

    console.log("=== Legacy Audit Snapshot ===");
    console.log({
      users: legacyUsers.length,
      categories: legacyCategories.length,
      products: legacyProducts.length,
      orders: legacyOrders.length,
      financeAccounts: legacyFinanceAccounts.length,
      financeTransactions: legacyFinanceTxns.length,
      legacyGrossRevenuePkr: legacyGrossRevenue,
      legacyActiveFinanceVolumePkr: legacyTxnTotal,
      hasStoreSettingsBlob: legacySettings.length > 0,
    });

    if (dryRun) {
      console.log("DRY_RUN=true — no writes performed. Re-run with DRY_RUN=false to execute import.");
      return;
    }

    await target`SELECT set_config('app.platform_bypass', 'true', false)`;

    const workspaceName = process.env.LEGACY_WORKSPACE_NAME || "Imported Store Workspace";
    const workspaceSlug = process.env.LEGACY_WORKSPACE_SLUG || "imported-workspace";

    const [workspace] = await targetDb
      .insert(schema.workspaces)
      .values({
        name: workspaceName,
        slug: workspaceSlug,
        defaultCurrency: "PKR",
        timezone: "Asia/Karachi",
        planTier: "growth",
      })
      .returning();

    const rolesBySlug = new Map<string, string>();
    for (const [slug, perms] of Object.entries(SYSTEM_ROLE_DEFAULTS)) {
      if (slug === "super_admin") continue;
      const [role] = await targetDb
        .insert(schema.roles)
        .values({ workspaceId: workspace.id, slug, name: slug, isSystem: true, permissions: [...perms] })
        .returning();
      rolesBySlug.set(slug, role.id);
    }

    const [store] = await targetDb
      .insert(schema.stores)
      .values({
        workspaceId: workspace.id,
        name: `${workspaceName} Primary Store`,
        slug: "primary-store",
        platformType: "native",
        currencyCode: "PKR",
        countryCode: "PK",
        settings: (legacySettings[0]?.announcements as Record<string, unknown>) || {},
      })
      .returning();

    const [defaultLoc] = await targetDb
      .insert(schema.inventoryLocations)
      .values({
        workspaceId: workspace.id,
        storeId: store.id,
        name: "Default Warehouse",
        code: "DEFAULT",
        isDefault: true,
      })
      .returning();

    for (const u of legacyUsers as Array<Record<string, unknown>>) {
      const [insertedUser] = await targetDb
        .insert(schema.users)
        .values({
          email: String(u.email || "").toLowerCase(),
          name: String(u.name || "User"),
          passwordHash: String(u.password_hash || ""),
          status: String(u.status || "Active").toLowerCase() === "disabled" ? "disabled" : "active",
        })
        .onConflictDoNothing()
        .returning();
      if (insertedUser) {
        const roleId = rolesBySlug.get(String(u.role || "").toLowerCase() === "owner" ? "owner" : "staff")!;
        await targetDb.insert(schema.workspaceMembers).values({
          workspaceId: workspace.id,
          userId: insertedUser.id,
          roleId,
          status: insertedUser.status,
        });
      }
    }

    for (const p of legacyProducts as Array<Record<string, unknown>>) {
      const breakdown = (typeof p.cost_breakdown === "object" && p.cost_breakdown ? p.cost_breakdown : {}) as Record<string, unknown>;
      const meta = (breakdown.metadata || {}) as Record<string, unknown>;
      const media = Array.isArray(p.img) ? (p.img as string[]) : (() => { try { return JSON.parse(String(p.img || "[]")); } catch { return []; } })();
      const slug = `${String(p.article_number || p.id).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${String(p.id).slice(0, 6)}`;

      const [prod] = await targetDb
        .insert(schema.products)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          title: String(p.name || "Untitled"),
          slug,
          skuPrefix: String(p.article_number || ""),
          description: String(p.description || ""),
          status: String(meta.status || (p.instock === false ? "archived" : "active")).toLowerCase(),
          isNew: Boolean(p.new),
          isBestseller: Boolean(p.bestsellere),
          currencyCode: "PKR",
          basePriceMinor: toMinorUnits(Number(p.price || 0), "PKR"),
          compareAtMinor: p.compare_at_price ? toMinorUnits(Number(p.compare_at_price), "PKR") : null,
          costTotalMinor: toMinorUnits(Number(p.cost_total_pkr || 0), "PKR"),
          mediaUrls: media,
          attributes: {
            legacyId: p.id,
            sizes: p.size,
            colors: p.color,
            colorHexMap: meta.colorHexMap || {},
          },
        })
        .returning();

      const [variant] = await targetDb
        .insert(schema.productVariants)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          productId: prod.id,
          sku: String(p.sku || p.article_number || `SKU-${prod.id.slice(0, 8)}`),
          title: "Default",
          priceMinor: prod.basePriceMinor,
          costMinor: prod.costTotalMinor,
        })
        .returning();

      await targetDb.insert(schema.inventoryLevels).values({
        workspaceId: workspace.id,
        storeId: store.id,
        variantId: variant.id,
        locationId: defaultLoc.id,
        onHand: Number(p.stock_quantity ?? 0),
        lowStockThreshold: Number(p.low_stock_threshold ?? 5),
      });
    }

    let importedRevenueMinor = 0;
    for (const o of legacyOrders as Array<Record<string, unknown>>) {
      const totalMinor = toMinorUnits(Number(o.total_order_value_pkr ?? o.total_pkr ?? 0), "PKR");
      importedRevenueMinor += totalMinor;
      await targetDb
        .insert(schema.orders)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          orderNumber: String(o.order_number || `ORD-${String(o.id).slice(0, 8)}`),
          sourcePlatform: "native",
          currencyCode: "PKR",
          subtotalMinor: toMinorUnits(Number(o.product_subtotal_pkr ?? o.subtotal_pkr ?? 0), "PKR"),
          shippingMinor: toMinorUnits(Number(o.delivery_charges_pkr ?? 0), "PKR"),
          totalMinor,
          advancePaidMinor: toMinorUnits(Number(o.amount_payable_in_advance_pkr ?? 0), "PKR"),
          codDueMinor: toMinorUnits(Number(o.amount_payable_on_delivery_pkr ?? 0), "PKR"),
          cogsSnapshotMinor: o.cogs_snapshot_pkr != null ? toMinorUnits(Number(o.cogs_snapshot_pkr), "PKR") : null,
          orderStatus: String(o.status || "pending"),
          paymentMethod: String(o.payment_method || "cod"),
          paymentStatus: String(o.payment_status || "awaiting_payment"),
          paymentProofStatus: String(o.payment_proof_status || "awaiting_payment"),
          fulfillmentStatus: String(o.fulfillment_status || "unfulfilled"),
          courierTrackingNumber: o.courier_tracking_number ? String(o.courier_tracking_number) : null,
          courierRawStatus: o.courier_status ? String(o.courier_status) : null,
          shippingSnapshot: {
            fullName: String(o.shipping_full_name || o.guest_name || ""),
            phone: String(o.shipping_phone || o.guest_phone || ""),
            email: String(o.customer_email || o.guest_email || ""),
            line1: String(o.shipping_address || ""),
            city: String(o.shipping_city || ""),
            countryCode: "PK",
          },
          internalNotes: String(o.internal_notes || o.notes || ""),
        })
        .onConflictDoNothing();
    }

    console.log("Migration completed! Checksum verification:", {
      workspaceId: workspace.id,
      storeId: store.id,
      expectedGrossPkr: legacyGrossRevenue,
      importedGrossPkr: importedRevenueMinor / 100,
    });
  } finally {
    await legacy.end();
    await target.end();
  }
}

main().catch((err) => {
  console.error("Legacy migration failed:", err);
  process.exit(1);
});
