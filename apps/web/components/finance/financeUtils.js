import { formatCompactTenantMoney, formatTenantMoney } from "../../lib/formatCurrency";

export const PERIODS = [
  ["all", "All time"],
  ["today", "Today"],
  ["month", "This month"],
  ["lastMonth", "Last month"],
  ["year", "This year"],
  ["custom", "Custom"],
];

export const TABS = [
  ["overview", "Overview"],
  ["cash", "Cashbook"],
  ["pnl", "Profit & Loss"],
  ["payments", "Settlements & Bills"],
  ["reports", "Reports"],
];

export const EXPENSE_CATEGORIES = [
  "Inventory / stock",
  "Manufacturing",
  "Packaging & supplies",
  "Marketing / Ads",
  "Shipping & fulfillment",
  "Software & tools",
  "Rent & utilities",
  "Payroll & team",
  "Operations",
  "Other",
];

export const ACCOUNT_KINDS = [
  { value: "bank", label: "Bank Account" },
  { value: "mobile_wallet", label: "Mobile Wallet" },
  { value: "cash", label: "Cash in Hand" },
  { value: "gateway", label: "Payment Gateway" },
];

export function money(value) {
  return formatTenantMoney(value);
}

export function compactMoney(value) {
  return formatCompactTenantMoney(value);
}

export function pct(value) {
  return `${Math.round(Number(value || 0))}%`;
}

export function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, Number(value || 0)));
}

export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthLabel(isoMonth) {
  const [, m] = String(isoMonth || "").split("-");
  return MONTHS[Number(m) - 1] || isoMonth;
}

export function sortFinanceAccounts(accounts = []) {
  return [...accounts]
    .filter((account) => account && account.isActive !== false)
    .sort((left, right) => {
      const leftOrder = Number(left.sortOrder ?? 999);
      const rightOrder = Number(right.sortOrder ?? 999);
      return leftOrder - rightOrder || String(left.name).localeCompare(String(right.name));
    });
}

export function entryTypeLabel(entryType = "") {
  const map = {
    business_expense: "Expense",
    inventory_purchase: "Inventory",
    owner_withdrawal: "Withdrawal",
    owner_investment: "Owner Capital",
    supplier_payment: "Supplier",
    courier_bank_receipt: "Courier Payout",
    postex_bank_receipt: "Courier Payout",
    customer_advance: "Advance",
    customer_refund: "Refund",
    other_income: "Income",
    cash_reset: "Adjustment",
    transfer_in: "Transfer In",
    transfer_out: "Transfer Out",
  };
  return map[entryType] || String(entryType).replaceAll("_", " ");
}

export function downloadCsv(kind, rows, report) {
  const escape = (value) => {
    let text = String(value ?? "");
    if (/^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  let header = [];
  let body = [];
  if (kind === "orders") {
    header = ["Order", "Customer", "City", "Delivered", "Units", "Sale", "Product cost", "Courier", "GST", "Tax", "Net profit", "Margin %"];
    body = rows.map((row) => [
      row.orderNumber || row.id,
      row.customer,
      row.city,
      row.deliveredAt,
      row.units,
      row.revenuePkr,
      row.costPkr,
      row.courierCostPkr,
      row.gstPkr,
      row.taxPkr,
      row.netProfitPkr,
      row.marginPercent,
    ]);
  } else if (kind === "products") {
    header = ["Product", "SKU", "Category", "Units sold", "Revenue", "Cost", "Profit", "Margin %", "Stock"];
    body = rows.map((row) => [
      row.name,
      row.sku,
      row.category,
      row.units,
      row.revenuePkr,
      row.costPkr,
      row.profitPkr,
      row.marginPercent,
      row.stock,
    ]);
  } else {
    const accountNames = new Map((report.accounts || []).map((account) => [String(account.id), account.name]));
    header = ["Date", "Type", "Direction", "Account", "Title", "Counterparty", "Category", "Amount", "Reference", "Voided"];
    body = rows.map((row) => [
      row.occurred_on,
      row.entry_type,
      row.cash_direction,
      accountNames.get(String(row.account_id)) || "Unassigned",
      row.title,
      row.counterparty,
      row.category,
      row.amount_pkr,
      row.reference,
      row.voided ? "yes" : "no",
    ]);
  }
  const csv = [header, ...body].map((line) => line.map(escape).join(",")).join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  link.download = `commerceos-${kind}-${report.period?.from || "all"}-${report.period?.to || "time"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}
