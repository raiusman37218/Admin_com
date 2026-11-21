import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { workspaces, stores } from "./identity";

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    imageUrl: text("image_url").notNull().default(""),
    status: text("status").notNull().default("active"), // active | draft | archived
    sortOrder: integer("sort_order").notNull().default(100),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("categories_store_slug_uniq").on(t.storeId, t.slug),
    index("categories_ws_store_idx").on(t.workspaceId, t.storeId, t.sortOrder),
  ],
);

export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    primaryCategoryId: uuid("primary_category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    productType: text("product_type").notNull().default("variable"), // simple | variable | digital | bundle
    brand: text("brand").notNull().default(""),
    skuPrefix: text("sku_prefix").notNull().default(""),
    description: text("description").notNull().default(""),
    seoTitle: text("seo_title").notNull().default(""),
    seoDescription: text("seo_description").notNull().default(""),
    weightGrams: integer("weight_grams"),
    dimensions: jsonb("dimensions")
      .$type<{ length?: number; width?: number; height?: number; unit?: string }>()
      .notNull()
      .default({}),
    optionsSchema: jsonb("options_schema")
      .$type<Array<{ name: string; values: string[] }>>()
      .notNull()
      .default([]),
    bundleItems: jsonb("bundle_items")
      .$type<Array<{ variantId: string; productId?: string; sku?: string; quantity: number }>>()
      .notNull()
      .default([]),
    status: text("status").notNull().default("active"), // active | draft | archived
    isNew: boolean("is_new").notNull().default(false),
    isBestseller: boolean("is_bestseller").notNull().default(false),
    currencyCode: text("currency_code").notNull().default("USD"),
    basePriceMinor: bigint("base_price_minor", { mode: "number" }).notNull().default(0),
    compareAtMinor: bigint("compare_at_minor", { mode: "number" }),
    costTotalMinor: bigint("cost_total_minor", { mode: "number" }).notNull().default(0),
    costBreakdown: jsonb("cost_breakdown").$type<Record<string, number>>().notNull().default({}),
    mediaUrls: jsonb("media_urls").$type<string[]>().notNull().default([]),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    /** Flexible vertical-specific attributes (sizes, colors, colorHexMap, fabric, dimensions, etc.) */
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    externalId: text("external_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("products_store_slug_uniq").on(t.storeId, t.slug),
    index("products_ws_store_status_idx").on(t.workspaceId, t.storeId, t.status),
    index("products_external_idx").on(t.storeId, t.externalId),
  ],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    barcode: text("barcode"),
    title: text("title").notNull().default("Default"),
    options: jsonb("options").$type<Record<string, string>>().notNull().default({}),
    priceMinor: bigint("price_minor", { mode: "number" }).notNull().default(0),
    compareAtMinor: bigint("compare_at_minor", { mode: "number" }),
    costMinor: bigint("cost_minor", { mode: "number" }).notNull().default(0),
    imageUrl: text("image_url"),
    weightGrams: integer("weight_grams"),
    isActive: boolean("is_active").notNull().default(true),
    externalVariantId: text("external_variant_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("product_variants_store_sku_uniq").on(t.storeId, t.sku),
    index("product_variants_product_idx").on(t.productId),
    index("product_variants_ws_idx").on(t.workspaceId),
  ],
);
