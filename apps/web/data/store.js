// Reusable category & option helpers for the standalone CommerceOS Admin Dashboard.
// Contains ZERO hardcoded single-brand products or database-vendor assumptions.

export const categories = ["All", "General", "Apparel", "Accessories", "Featured"];
const categoryMetaSeparator = "||";

export const categoryDetails = {};

export const DEFAULT_KURTI_BOTTOM_OPTIONS = [];
export const DEFAULT_COORD_BOTTOM_OPTIONS = [];
export const DEFAULT_SUIT_3PC_OPTIONS = [];

export const products = [];

export function normalizeCategory(value) {
  const raw = String(value || "").split(categoryMetaSeparator)[0].trim();
  return raw || "Uncategorized";
}

export function slugifyCategory(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function categoryToSlug(value) {
  return slugifyCategory(normalizeCategory(value));
}

export function parseCategorySelection(value) {
  const [category = "", subcategory = "", collection = ""] = String(value || "")
    .split(categoryMetaSeparator)
    .map((part) => part.trim());

  return {
    category: normalizeCategory(category),
    subcategory,
    collection,
  };
}
