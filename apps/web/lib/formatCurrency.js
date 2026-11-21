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
  const raw = Number(value || 0);
  const n = Number.isFinite(raw) ? raw : 0;
  const sign = n < 0 ? "-" : "";
  const absNum = Math.abs(n);
  const hasFraction = Math.abs(absNum - Math.trunc(absNum)) >= 0.005;
  const abs = absNum.toLocaleString("en-US", {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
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
