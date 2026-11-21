const SYMBOLS = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  PKR: "Rs. ",
  AED: "AED ",
  SAR: "SAR ",
  CAD: "CA$",
  AUD: "A$",
  INR: "₹",
};

export function getActiveCurrencyCode() {
  if (typeof window !== "undefined" && window.__COMMERCEOS_CURRENCY__) {
    return String(window.__COMMERCEOS_CURRENCY__).toUpperCase();
  }
  return "USD";
}

export function getCurrencySymbol(overrideCode) {
  const code = (overrideCode || getActiveCurrencyCode()).toUpperCase();
  return SYMBOLS[code] || `${code} `;
}

export function formatTenantMoney(value = 0, overrideCode) {
  const code = (overrideCode || getActiveCurrencyCode()).toUpperCase();
  const n = Math.round(Number(value || 0));
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(Number.isFinite(n) ? n : 0).toLocaleString("en-US");
  const sym = SYMBOLS[code] || `${code} `;
  return `${sign}${sym}${abs}`;
}

export function formatCompactTenantMoney(value = 0, overrideCode) {
  const code = (overrideCode || getActiveCurrencyCode()).toUpperCase();
  const sym = SYMBOLS[code] || `${code} `;
  const n = Number(value || 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const trim = (s) => s.replace(/\.0$/, "");
  if (abs >= 1_000_000) return `${sign}${sym}${trim((abs / 1_000_000).toFixed(1))}M`;
  if (abs >= 1_000) return `${sign}${sym}${trim((abs / 1_000).toFixed(1))}k`;
  return `${sign}${sym}${Math.round(abs)}`;
}
