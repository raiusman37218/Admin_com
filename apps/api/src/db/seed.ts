import { randomBytes, scryptSync } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { SYSTEM_ROLE_DEFAULTS, toMinorUnits } from "@commerce-os/shared";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";
import * as schema from "./schema";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("base64url");
  const hash = scryptSync(password, salt, 64).toString("base64url");
  return `scrypt:${salt}:${hash}`;
}

async function seed() {
  const env = getEnv();
  if (env.NODE_ENV === "production" && process.env.ALLOW_PROD_SEED !== "true") {
    throw new Error(
      "Refusing to run demo seed in production. Set ALLOW_PROD_SEED=true explicitly if intended.",
    );
  }
  const dbUrl = env.DATABASE_ADMIN_URL || env.DATABASE_URL;
  const conn = normalizePgConnection(dbUrl, { direct: true, max: 1 });
  const client = postgres(conn.url, conn.options);
  const db = drizzle(client, { schema });

  try {
    await client`SELECT set_config('app.platform_bypass', 'true', false)`;

    const demoEmail = process.env.SEED_OWNER_EMAIL || "owner@demo.commerceos.app";
    const demoPassword = process.env.SEED_OWNER_PASSWORD || "ChangeMeNow!2026";

    const existingUsers = await db.select().from(schema.users).where(eq(schema.users.email, demoEmail));
    let owner = existingUsers[0];
    if (!owner) {
      [owner] = await db
        .insert(schema.users)
        .values({
          email: demoEmail,
          name: "Workspace Owner",
          passwordHash: hashPassword(demoPassword),
          isPlatformSuperAdmin: true,
          status: "active",
        })
        .returning();
    }

    const existingWs = await db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, "demo-commerce"));
    let workspace = existingWs[0];
    if (!workspace) {
      [workspace] = await db
        .insert(schema.workspaces)
        .values({
          name: "Demo Commerce Co.",
          slug: "demo-commerce",
          defaultCurrency: "USD",
          timezone: "UTC",
          planTier: "growth",
        })
        .returning();
    }

    const roleMap = new Map<string, string>();
    for (const [slug, perms] of Object.entries(SYSTEM_ROLE_DEFAULTS)) {
      if (slug === "super_admin") continue;
      const [r] = await db
        .insert(schema.roles)
        .values({
          workspaceId: workspace.id,
          slug,
          name: slug.charAt(0).toUpperCase() + slug.slice(1),
          isSystem: true,
          permissions: [...perms],
        })
        .onConflictDoNothing()
        .returning();
      if (r) roleMap.set(slug, r.id);
    }

    const ownerRoleId =
      roleMap.get("owner") ||
      (
        await db
          .select()
          .from(schema.roles)
          .where(and(eq(schema.roles.workspaceId, workspace.id), eq(schema.roles.slug, "owner")))
          .limit(1)
      )[0]?.id;

    if (ownerRoleId) {
      await db
        .insert(schema.workspaceMembers)
        .values({
          workspaceId: workspace.id,
          userId: owner.id,
          roleId: ownerRoleId,
          status: "active",
        })
        .onConflictDoNothing();
    }

    await db
      .insert(schema.subscriptions)
      .values({
        workspaceId: workspace.id,
        planCode: "growth",
        status: "active",
        maxStores: 10,
        maxMembers: 25,
        maxMonthlyOrders: 50000,
      })
      .onConflictDoNothing();

    let [store] = await db
      .select()
      .from(schema.stores)
      .where(eq(schema.stores.workspaceId, workspace.id))
      .limit(1);

    if (!store) {
      [store] = await db
        .insert(schema.stores)
        .values({
          workspaceId: workspace.id,
          name: "Flagship Direct Store",
          slug: "flagship-direct",
          platformType: "native",
          currencyCode: "USD",
          countryCode: "US",
          settings: {
            paymentSettings: {
              codEnabled: true,
              manualTransferEnabled: true,
              codDeliveryChargeMinor: toMinorUnits(8, "USD"),
            },
          },
        })
        .returning();

      // Add a second native multi-currency store so multi-store switching is immediately visible
      await db
        .insert(schema.stores)
        .values({
          workspaceId: workspace.id,
          name: "UK Direct Store",
          slug: "uk-direct",
          platformType: "native",
          currencyCode: "GBP",
          countryCode: "GB",
        })
        .onConflictDoNothing();
    }

    let [loc] = await db
      .select()
      .from(schema.inventoryLocations)
      .where(eq(schema.inventoryLocations.storeId, store.id))
      .limit(1);

    if (!loc) {
      [loc] = await db
        .insert(schema.inventoryLocations)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          name: "Main Fulfillment Warehouse",
          code: "MAIN-WH",
          city: "New York",
          isDefault: true,
        })
        .returning();
    }

    await db
      .insert(schema.financeAccounts)
      .values([
        {
          workspaceId: workspace.id,
          slug: "operating_bank",
          name: "Operating Bank Account",
          kind: "bank",
          currencyCode: "USD",
          openingBalanceMinor: toMinorUnits(12500, "USD"),
          sortOrder: 1,
        },
        {
          workspaceId: workspace.id,
          slug: "cod_wallet",
          name: "Courier COD Receivable Wallet",
          kind: "courier_wallet",
          currencyCode: "USD",
          openingBalanceMinor: toMinorUnits(1850, "USD"),
          sortOrder: 2,
        },
        {
          workspaceId: workspace.id,
          slug: "petty_cash",
          name: "Petty Cash",
          kind: "cash",
          currencyCode: "USD",
          openingBalanceMinor: toMinorUnits(650, "USD"),
          sortOrder: 3,
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(schema.financeSettings)
      .values({ workspaceId: workspace.id })
      .onConflictDoNothing();

    // Seed sample categories, products, customers & orders if store is empty
    const existingProds = await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(eq(schema.products.storeId, store.id))
      .limit(1);

    if (!existingProds.length) {
      await db
        .insert(schema.categories)
        .values([
          { workspaceId: workspace.id, storeId: store.id, name: "Apparel", slug: "apparel", sortOrder: 10 },
          { workspaceId: workspace.id, storeId: store.id, name: "Accessories", slug: "accessories", sortOrder: 20 },
          { workspaceId: workspace.id, storeId: store.id, name: "Footwear", slug: "footwear", sortOrder: 30 },
        ])
        .onConflictDoNothing();

      const sampleProducts = [
        { title: "Signature Linen Overshirt", slug: "signature-linen-overshirt", sku: "APP-1001", price: 89, cost: 32, stock: 42, category: "Apparel", isNew: true },
        { title: "Everyday Merino Crewneck", slug: "everyday-merino-crewneck", sku: "APP-1002", price: 115, cost: 44, stock: 18, category: "Apparel", isBestseller: true },
        { title: "Minimalist Leather Tote", slug: "minimalist-leather-tote", sku: "ACC-2001", price: 165, cost: 58, stock: 4, category: "Accessories", isBestseller: true },
        { title: "Canvas Weekender Bag", slug: "canvas-weekender-bag", sku: "ACC-2002", price: 135, cost: 49, stock: 26, category: "Accessories" },
      ];

      const createdProds: Array<{ id: string; variantId: string; title: string; sku: string; priceMinor: number; costMinor: number }> = [];

      for (const sp of sampleProducts) {
        const priceMinor = toMinorUnits(sp.price, "USD");
        const costMinor = toMinorUnits(sp.cost, "USD");
        const [prod] = await db
          .insert(schema.products)
          .values({
            workspaceId: workspace.id,
            storeId: store.id,
            title: sp.title,
            slug: sp.slug,
            skuPrefix: sp.sku,
            description: `Premium ${sp.title} ready for omnichannel fulfillment.`,
            status: "active",
            isNew: Boolean(sp.isNew),
            isBestseller: Boolean(sp.isBestseller),
            currencyCode: "USD",
            basePriceMinor: priceMinor,
            costTotalMinor: costMinor,
            mediaUrls: ["/brand-mark.svg"],
            attributes: { category: sp.category, categories: [sp.category], sizes: ["S", "M", "L"], colors: ["Forest Green", "Ivory"] },
          })
          .returning();

        const [variant] = await db
          .insert(schema.productVariants)
          .values({
            workspaceId: workspace.id,
            storeId: store.id,
            productId: prod.id,
            sku: sp.sku,
            title: "Standard",
            priceMinor,
            costMinor,
          })
          .returning();

        await db.insert(schema.inventoryLevels).values({
          workspaceId: workspace.id,
          storeId: store.id,
          variantId: variant.id,
          locationId: loc.id,
          onHand: sp.stock,
          lowStockThreshold: 5,
        });

        createdProds.push({ id: prod.id, variantId: variant.id, title: sp.title, sku: sp.sku, priceMinor, costMinor });
      }

      const [c1] = await db
        .insert(schema.customers)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          fullName: "Sarah Jenkins",
          email: "sarah.jenkins@example.com",
          phone: "+1-555-0142",
          city: "Austin",
          countryCode: "US",
          ordersCount: 2,
          lifetimeValueMinor: toMinorUnits(313, "USD"),
          currencyCode: "USD",
        })
        .returning();

      const [c2] = await db
        .insert(schema.customers)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          fullName: "Daniel Brooks",
          email: "daniel.brooks@example.com",
          phone: "+1-555-0188",
          city: "Seattle",
          countryCode: "US",
          ordersCount: 1,
          lifetimeValueMinor: toMinorUnits(175, "USD"),
          currencyCode: "USD",
        })
        .returning();

      const sampleOrders = [
        {
          number: "ORD-1001",
          customerId: c1.id,
          name: c1.fullName,
          email: c1.email!,
          phone: c1.phone!,
          city: "Austin",
          status: "delivered",
          rawCourier: "Delivered",
          norm: "delivered",
          payStatus: "Paid",
          prod: createdProds[0],
          qty: 2,
          deliveredAt: new Date(Date.now() - 2 * 86400000),
          tracking: "TRK-88291041",
        },
        {
          number: "ORD-1002",
          customerId: c2.id,
          name: c2.fullName,
          email: c2.email!,
          phone: c2.phone!,
          city: "Seattle",
          status: "shipped",
          rawCourier: "Booked",
          norm: "booked",
          payStatus: "Payment Verified",
          prod: createdProds[2],
          qty: 1,
          deliveredAt: null,
          tracking: "TRK-88291099",
        },
        {
          number: "ORD-1003",
          customerId: c1.id,
          name: c1.fullName,
          email: c1.email!,
          phone: c1.phone!,
          city: "Austin",
          status: "delivered",
          rawCourier: "Delivered",
          norm: "delivered",
          payStatus: "Paid",
          prod: createdProds[1],
          qty: 1,
          deliveredAt: new Date(Date.now() - 86400000),
          tracking: "TRK-88291112",
        },
      ];

      for (const so of sampleOrders) {
        const sub = so.prod.priceMinor * so.qty;
        const cogs = so.prod.costMinor * so.qty;
        const [ord] = await db
          .insert(schema.orders)
          .values({
            workspaceId: workspace.id,
            storeId: store.id,
            customerId: so.customerId,
            orderNumber: so.number,
            sourcePlatform: "native",
            currencyCode: "USD",
            subtotalMinor: sub,
            shippingMinor: toMinorUnits(10, "USD"),
            totalMinor: sub + toMinorUnits(10, "USD"),
            advancePaidMinor: so.payStatus === "Paid" ? sub + toMinorUnits(10, "USD") : 0,
            codDueMinor: so.payStatus === "Paid" ? 0 : sub + toMinorUnits(10, "USD"),
            cogsSnapshotMinor: so.deliveredAt ? cogs : null,
            cogsSnapshotAt: so.deliveredAt,
            orderStatus: so.status,
            paymentMethod: so.payStatus === "Paid" ? "card" : "cod",
            paymentStatus: so.payStatus,
            paymentProofStatus: so.payStatus,
            fulfillmentStatus: so.deliveredAt ? "delivered" : "shipped",
            courierProvider: "manual",
            courierTrackingNumber: so.tracking,
            courierRawStatus: so.rawCourier,
            courierNormalizedStatus: so.norm,
            shippingSnapshot: { fullName: so.name, email: so.email, phone: so.phone, line1: "742 Evergreen Terrace", city: so.city, countryCode: "US" },
            deliveredAt: so.deliveredAt,
          })
          .returning();

        await db.insert(schema.orderItems).values({
          workspaceId: workspace.id,
          orderId: ord.id,
          productId: so.prod.id,
          variantId: so.prod.variantId,
          title: so.prod.title,
          sku: so.prod.sku,
          quantity: so.qty,
          unitPriceMinor: so.prod.priceMinor,
          unitCostMinor: so.prod.costMinor,
          lineTotalMinor: sub,
        });
      }
    }

    console.log(`Seed complete for workspace '${workspace.slug}'. Owner email: ${demoEmail}`);
  } finally {
    await client.end();
  }
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
