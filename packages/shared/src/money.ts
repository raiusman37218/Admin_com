export interface CurrencySpec {
  code: string;
  symbol: string;
  minorDigits: number;
  locale: string;
  name: string;
}

export const SUPPORTED_CURRENCIES: Record<string, CurrencySpec> = {
  USD: { code: "USD", symbol: "$", minorDigits: 2, locale: "en-US", name: "US Dollar" },
  EUR: { code: "EUR", symbol: "€", minorDigits: 2, locale: "de-DE", name: "Euro" },
  GBP: { code: "GBP", symbol: "£", minorDigits: 2, locale: "en-GB", name: "British Pound" },
  PKR: { code: "PKR", symbol: "Rs.", minorDigits: 2, locale: "en-PK", name: "Pakistani Rupee" },
  AED: { code: "AED", symbol: "AED", minorDigits: 2, locale: "en-AE", name: "UAE Dirham" },
  SAR: { code: "SAR", symbol: "SAR", minorDigits: 2, locale: "en-SA", name: "Saudi Riyal" },
  CAD: { code: "CAD", symbol: "CA$", minorDigits: 2, locale: "en-CA", name: "Canadian Dollar" },
  AUD: { code: "AUD", symbol: "A$", minorDigits: 2, locale: "en-AU", name: "Australian Dollar" },
  INR: { code: "INR", symbol: "₹", minorDigits: 2, locale: "en-IN", name: "Indian Rupee" },
};

export function getCurrencySpec(code = "USD"): CurrencySpec {
  const upper = String(code || "USD").trim().toUpperCase();
  return SUPPORTED_CURRENCIES[upper] || {
    code: upper.slice(0, 3) || "USD",
    symbol: upper.slice(0, 3) || "$",
    minorDigits: 2,
    locale: "en-US",
    name: upper,
  };
}

/** Convert decimal major amount (e.g. 49.99) to exact integer minor units (4999). */
export function toMinorUnits(majorAmount: number | string, currencyCode = "USD"): number {
  const spec = getCurrencySpec(currencyCode);
  const factor = Math.pow(10, spec.minorDigits);
  const num = Number(majorAmount || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * factor);
}

/** Convert integer minor units (e.g. 4999) back to decimal major units (49.99). */
export function fromMinorUnits(minorAmount: number | bigint | string, currencyCode = "USD"): number {
  const spec = getCurrencySpec(currencyCode);
  const factor = Math.pow(10, spec.minorDigits);
  const num = Number(minorAmount || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num) / factor;
}

export function formatMinorMoney(
  minorAmount: number | bigint | string,
  currencyCode = "USD",
  { showDecimals = false }: { showDecimals?: boolean } = {},
): string {
  const spec = getCurrencySpec(currencyCode);
  const major = fromMinorUnits(minorAmount, spec.code);
  try {
    return new Intl.NumberFormat(spec.locale, {
      style: "currency",
      currency: spec.code,
      minimumFractionDigits: showDecimals ? spec.minorDigits : 0,
      maximumFractionDigits: showDecimals ? spec.minorDigits : 0,
    }).format(major);
  } catch {
    return `${spec.symbol} ${Math.round(major).toLocaleString("en-US")}`;
  }
}
