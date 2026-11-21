"use client";

import { formatCompactTenantMoney, formatTenantMoney } from "../../lib/formatCurrency";

import {
  AlertTriangle, ArrowDownRight, ArrowLeftRight, ArrowRight, ArrowUpRight, BadgeCheck, Banknote, Boxes,
  CalendarClock, CheckCircle2, CircleDollarSign, Flame, Gauge, Info, Landmark, Lightbulb, Loader2,
  Megaphone, Package, PiggyBank, Plus, RefreshCw, RotateCcw, Settings2, ShieldAlert, ShoppingBag,
  Sparkles, Target, TrendingDown, TrendingUp, Trophy, Truck, WalletCards,
} from "lucide-react";

/* ---------------------------------------------------------------------------
   Formatting helpers
   --------------------------------------------------------------------------- */

function money(value) {
  return formatTenantMoney(value);
}

function compactMoney(value) {
  return formatCompactTenantMoney(value);
}

function pct(value) {
  return `${Math.round(Number(value || 0))}%`;
}

function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, Number(value || 0)));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(isoMonth) {
  const [, m] = String(isoMonth || "").split("-");
  return MONTHS[Number(m) - 1] || isoMonth;
}

function deltaPercent(current, previous) {
  const c = Number(current || 0);
  const p = Number(previous || 0);
  if (!p) return c ? null : 0;
  return Math.round(((c - p) / Math.abs(p)) * 100);
}

const LEVEL_RANK = { danger: 0, warning: 1, info: 2 };

/* ---------------------------------------------------------------------------
   Business health score (0–100)
   --------------------------------------------------------------------------- */

function computeHealth({ pnl, sales, cash, suppliers, settings, paymentScenarios }) {
  const threshold = Number(settings?.lowCashThresholdPkr || 0);
  const hasSales = Number(pnl.revenuePkr || 0) > 0;

  const profitScore = !hasSales ? 15 : pnl.netProfitPkr <= 0 ? 0 : pnl.marginPercent >= 20 ? 30 : pnl.marginPercent >= 10 ? 24 : 18;
  const cashScore = cash.availableCashPkr < 0 ? 0 : cash.availableCashPkr < threshold ? 10 : 25;
  const forecastScore = cash.expectedClosingCashPkr < 0 ? 0 : cash.expectedClosingCashPkr < threshold ? 8 : 15;
  const returnScore = sales.returnRatePercent <= 10 ? 15 : sales.returnRatePercent <= 20 ? 8 : 0;
  const billScore = suppliers.overdue.length ? 0 : 10;
  const verifyScore = paymentScenarios.needsVerificationCount ? 2 : 5;

  const score = profitScore + cashScore + forecastScore + returnScore + billScore + verifyScore;
  const status = score >= 75 ? "good" : score >= 50 ? "warn" : "bad";

  const checks = [
    { key: "profit", label: !hasSales ? "Awaiting sales" : pnl.netProfitPkr > 0 ? "Profitable" : "Net Loss", ok: !hasSales || pnl.netProfitPkr > 0 },
    { key: "cash", label: cash.availableCashPkr < 0 ? "Negative Cash" : cash.availableCashPkr < threshold ? "Low Cash" : "Cash Healthy", ok: cashScore === 25 },
    { key: "returns", label: `Returns ${pct(sales.returnRatePercent)}`, ok: sales.returnRatePercent <= 10 },
    { key: "bills", label: suppliers.overdue.length ? `${suppliers.overdue.length} bill overdue` : "Bills clear", ok: !suppliers.overdue.length },
  ];

  return { score, status, checks };
}

/* ---------------------------------------------------------------------------
   Small presentational pieces
   --------------------------------------------------------------------------- */

function ScoreRing({ score, status }) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamp(score) / 100) * circumference;
  return (
    <div className={`fo-ring fo-ring-${status}`} role="img" aria-label={`Business health score ${score} out of 100`}>
      <svg viewBox="0 0 110 110" width="110" height="110">
        <circle cx="55" cy="55" r={radius} className="fo-ringTrack" />
        <circle
          cx="55"
          cy="55"
          r={radius}
          className="fo-ringValue"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="fo-ringLabel">
        <b>{score}</b>
        <span>/ 100</span>
      </div>
    </div>
  );
}

function SectionHead({ icon: Icon, eyebrow, title, subtitle, right }) {
  return (
    <div className="fo-sectionHead">
      <div className="fo-sectionHeadText">
        {eyebrow ? (
          <span className="fo-eyebrow">
            {Icon ? <Icon size={13} /> : null}
            {eyebrow}
          </span>
        ) : null}
        <h3>{title}</h3>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {right}
    </div>
  );
}

function LinkButton({ children, onClick }) {
  return (
    <button type="button" className="fo-linkBtn" onClick={onClick}>
      {children} <ArrowRight size={13} />
    </button>
  );
}

function Delta({ value, inverse = false, suffix = "vs last month" }) {
  if (value === null) return <span className="fo-delta fo-delta-neutral">New</span>;
  if (!value) return <span className="fo-delta fo-delta-neutral">Flat · {suffix}</span>;
  const up = value > 0;
  const good = inverse ? !up : up;
  return (
    <span className={`fo-delta ${good ? "fo-delta-up" : "fo-delta-down"}`}>
      {up ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
      {Math.abs(value)}% {suffix}
    </span>
  );
}

/* ---------------------------------------------------------------------------
   Main Overview
   --------------------------------------------------------------------------- */

export default function FinanceOverview({
  report,
  trend = [],
  trendLoading = false,
  paymentScenarios,
  sortedAccounts = [],
  unassignedCount = 0,
  postexReceiptAccountId = "",
  busy = false,
  onNavigate,
  onOpenModal,
  onBackfill,
}) {
  const { cash, sales, pnl, postex, advances, suppliers, marketing, inventory, alerts = [], products = [], categories = [], orders = [], settings = {} } = report;
  const periodLabel = report.period?.label || "This period";
  const threshold = Number(settings.lowCashThresholdPkr || 0);
  const hasSales = Number(pnl.revenuePkr || 0) > 0;
  const health = computeHealth({ pnl, sales, cash, suppliers, settings, paymentScenarios });
  const safeToSpend = Math.max(0, Number(cash.expectedClosingCashPkr || 0) - threshold);
  const profitPer100 = hasSales ? Math.round((pnl.netProfitPkr / pnl.revenuePkr) * 100) : 0;

  /* ---------------- Headline (plain-language verdict) ---------------- */
  let headline;
  let subline;
  if (!hasSales) {
    headline = `No delivered sales recorded for ${periodLabel.toLowerCase()} yet.`;
    subline = sales.pipelineOrders
      ? `${sales.pipelineOrders} active order${sales.pipelineOrders === 1 ? "" : "s"} (${money(sales.pipelineValuePkr)}) are in progress — recognized profit will appear once delivered.`
      : "Once orders are marked delivered, revenue, margins, and profitability insights will appear here automatically.";
  } else if (pnl.netProfitPkr >= 0) {
    headline = `Business is profitable — ${money(pnl.netProfitPkr)} net profit.`;
    subline = `${profitPer100}% net margin across ${sales.deliveredOrders} delivered order${sales.deliveredOrders === 1 ? "" : "s"} (${sales.unitsSold} units sold).`;
  } else {
    headline = `Net loss of ${money(Math.abs(pnl.netProfitPkr))} in ${periodLabel.toLowerCase()}.`;
    subline = "Total costs exceed recognized revenue — review the Unit Economics breakdown below to spot margin leaks.";
  }

  const statusText = {
    good: { label: "Financially Healthy", icon: CheckCircle2 },
    warn: { label: "Needs Attention", icon: AlertTriangle },
    bad: { label: "Immediate Action Required", icon: ShieldAlert },
  }[health.status];
  const StatusIcon = statusText.icon;

  /* ---------------- Action center ---------------- */
  const lossOrders = orders.filter((row) => row.netProfitPkr < 0);
  const pendingSync = Number(pnl.estimatedCogsOrderCount || 0) + Number(advances.notInCashCount || 0);
  const actionItems = [];

  if (cash.availableCashPkr < 0) {
    actionItems.push({
      id: "negative_cash", level: "danger", icon: ShieldAlert,
      title: "Available cash balance is negative",
      detail: "A payout receipt may be unrecorded or an expense duplicated. Review your Cash Ledger.",
      amount: cash.availableCashPkr, cta: "Open Cashbook", onClick: () => onNavigate("cash"),
    });
  } else if (threshold && cash.availableCashPkr < threshold) {
    actionItems.push({
      id: "low_cash", level: "danger", icon: ShieldAlert,
      title: "Cash is below your configured reserve threshold",
      detail: `Minimum reserve is ${money(threshold)}. Collect pending courier payouts and customer advances before new spend.`,
      amount: cash.availableCashPkr, cta: "Open Cashbook", onClick: () => onNavigate("cash"),
    });
  }
  if (suppliers.overdue.length) {
    const overdueTotal = suppliers.overdue.reduce((sum, bill) => sum + Number(bill.remaining_pkr || 0), 0);
    actionItems.push({
      id: "supplier_overdue", level: "danger", icon: CalendarClock,
      title: `${suppliers.overdue.length} overdue supplier bill${suppliers.overdue.length === 1 ? "" : "s"}`,
      detail: suppliers.overdue.slice(0, 3).map((bill) => bill.supplier).filter(Boolean).join(", ") || "Settle overdue invoices to maintain vendor terms.",
      amount: overdueTotal, cta: "Pay Bills", onClick: () => onNavigate("bills", { filter: "overdue" }),
    });
  }
  if (paymentScenarios.needsVerificationCount) {
    actionItems.push({
      id: "pending_advance_verification", level: "warning", icon: BadgeCheck,
      title: `${paymentScenarios.needsVerificationCount} customer payment${paymentScenarios.needsVerificationCount === 1 ? "" : "s"} awaiting verification`,
      detail: "Verifying customer advance payments posts funds directly to your cash ledger and clears orders for dispatch.",
      amount: paymentScenarios.needsVerificationPkr, cta: "Verify Now", onClick: () => onNavigate("verify"),
    });
  }
  if (postex.stuckReceivables?.length) {
    actionItems.push({
      id: "receivable_stuck", level: "warning", icon: Truck,
      title: `${postex.stuckReceivables.length} delivered COD order${postex.stuckReceivables.length === 1 ? "" : "s"} overdue for remittance`,
      detail: `Oldest unsettled order has been waiting ${postex.stuckReceivables[0]?.daysWaiting || 0} days. Confirm settlement batch with your carrier.`,
      cta: "View Settlements", onClick: () => onNavigate("payments"),
    });
  }
  if (suppliers.dueSoon?.length) {
    actionItems.push({
      id: "supplier_due_soon", level: "warning", icon: CalendarClock,
      title: `${suppliers.dueSoon.length} supplier bill${suppliers.dueSoon.length === 1 ? "" : "s"} due soon`,
      detail: suppliers.dueSoon.slice(0, 3).map((bill) => `${bill.supplier} (${bill.due_date})`).join(" · "),
      amount: suppliers.dueSoon.reduce((sum, bill) => sum + Number(bill.remaining_pkr || 0), 0),
      cta: "Review Bills", onClick: () => onNavigate("bills", { filter: "open" }),
    });
  }
  if (lossOrders.length) {
    actionItems.push({
      id: "loss_orders", level: "warning", icon: TrendingDown,
      title: `${lossOrders.length} order${lossOrders.length === 1 ? "" : "s"} delivered at a net loss`,
      detail: "Review unit pricing, shipping fees, and discounts on these orders to protect margins.",
      amount: lossOrders.reduce((sum, row) => sum + row.netProfitPkr, 0),
      cta: "Inspect Orders", onClick: () => onNavigate("lossOrders"),
    });
  }
  if (inventory.missingCostCount) {
    actionItems.push({
      id: "missing_cost", level: "warning", icon: Package,
      title: `${inventory.missingCostCount} product${inventory.missingCostCount === 1 ? "" : "s"} missing unit cost`,
      detail: "Without product cost prices, gross profit is overstated. Add unit costs in the Products catalog.",
    });
  }
  if (postex.receivablePkr > 0) {
    actionItems.push({
      id: "postex_receivable", level: "info", icon: Landmark,
      title: "Courier COD payouts pending remittance",
      detail: "Record the bank receipt once your carrier settles the remittance batch to update liquid cash.",
      amount: postex.receivablePkr, cta: "Record Receipt",
      onClick: () => onOpenModal("income", { account: postexReceiptAccountId, incomeType: "postex_bank_receipt" }),
    });
  }
  if (pendingSync > 0) {
    actionItems.push({
      id: "estimated_cogs", level: "info", icon: RefreshCw,
      title: `${pendingSync} financial record${pendingSync === 1 ? "" : "s"} pending sync & COGS lock`,
      detail: "Lock frozen unit costs on delivered orders and post any verified customer advances to the cashbook.",
      cta: busy ? "Syncing..." : "Sync & Lock", onClick: onBackfill, disabled: busy,
    });
  }
  if (unassignedCount > 0) {
    actionItems.push({
      id: "unassigned_cash", level: "info", icon: WalletCards,
      title: `${unassignedCount} ledger entr${unassignedCount === 1 ? "y" : "ies"} missing an account`,
      detail: "Assign an operating bank or cash account so each account balance stays accurate.",
      cta: "Assign Account", onClick: () => onNavigate("cash", { account: "unassigned" }),
    });
  }
  const knownIds = new Set(actionItems.map((item) => item.id).concat(["low_cash", "negative_cash"]));
  alerts.filter((alert) => !knownIds.has(alert.id)).forEach((alert) => {
    actionItems.push({ id: alert.id, level: alert.level === "danger" ? "danger" : alert.level === "warning" ? "warning" : "info", icon: Info, title: alert.title, detail: alert.detail });
  });
  actionItems.sort((a, b) => (LEVEL_RANK[a.level] ?? 3) - (LEVEL_RANK[b.level] ?? 3));
  const urgentCount = actionItems.filter((item) => item.level === "danger").length;

  /* ---------------- Smart decisions ---------------- */
  const decisions = [];

  // 1) Safe spending capacity
  decisions.push(safeToSpend > 0
    ? {
      id: "spend", tone: "good", icon: PiggyBank,
      question: "Safe inventory & ad budget?",
      verdict: `Up to ${money(safeToSpend)}`,
      detail: threshold
        ? `Available after covering 30-day payables and maintaining your ${money(threshold)} minimum cash reserve.`
        : "Available after reserving cash for supplier bills due within the next 30 days.",
    }
    : {
      id: "spend", tone: "bad", icon: PiggyBank,
      question: "Safe inventory & ad budget?",
      verdict: "Hold new spend",
      detail: "30-day projected cash falls below your reserve threshold. Collect carrier payouts and customer advances first.",
    });

  // 2) Top performing product
  const topProduct = products.find((row) => row.profitPkr > 0);
  if (topProduct) {
    const lowStock = Number(topProduct.stock || 0) <= 5;
    decisions.push({
      id: "push", tone: "good", icon: Trophy,
      question: "Top product to scale?",
      verdict: topProduct.name,
      detail: `${topProduct.units} sold, ${money(topProduct.profitPkr)} profit (${pct(topProduct.marginPercent)} margin). ${lowStock ? `Only ${topProduct.stock} units left — prioritize restocking.` : "Strong candidate to increase ad spend and inventory."}`,
      badge: lowStock ? "Low stock" : "Best seller",
    });
  }

  // 3) Product needing margin attention
  const attention = [...products]
    .filter((row) => row.units > 0 && row !== topProduct)
    .sort((a, b) => a.marginPercent - b.marginPercent)[0];
  if (attention && (attention.marginPercent < 25 || attention.profitPkr < 0)) {
    decisions.push({
      id: "fix", tone: attention.profitPkr < 0 ? "bad" : "warn", icon: Target,
      question: "Product needing margin review?",
      verdict: attention.name,
      detail: attention.profitPkr < 0
        ? `Generating a net loss of ${money(Math.abs(attention.profitPkr))}. Raise pricing or reduce unit/shipping cost.`
        : `Margin is only ${pct(attention.marginPercent)}. Optimizing price or supplier cost will lift net profitability.`,
      badge: attention.profitPkr < 0 ? "Loss" : "Low margin",
    });
  }

  // 4) Marketing ROAS
  if (marketing.spendPkr > 0) {
    const roas = Number(marketing.roas || 0);
    decisions.push({
      id: "ads", tone: roas >= 3 ? "good" : roas >= 1.5 ? "warn" : "bad", icon: Megaphone,
      question: "Advertising performance?",
      verdict: roas >= 3 ? "Scale winning campaigns" : roas >= 1.5 ? "Optimize creative & targeting" : "Reduce ad spend",
      detail: `ROAS is ${roas}x (${money(marketing.spendPkr)} spend generating ${money(marketing.attributedSalesPkr)} attributed sales${marketing.cacPkr ? `, CAC ${money(marketing.cacPkr)}` : ""}).`,
      cta: { label: "View Campaigns", onClick: () => onNavigate("reports") },
    });
  } else {
    decisions.push({
      id: "ads", tone: "neutral", icon: Megaphone,
      question: "Advertising performance?",
      verdict: "No campaign data",
      detail: "Log your Meta, Google, or TikTok campaign spend and attributed sales to track live ROAS and CAC.",
      cta: { label: "Log Campaign", onClick: () => onOpenModal("campaign") },
    });
  }

  // 5) Returns
  if (sales.deliveredOrders + sales.returnedOrders > 0) {
    const rate = Number(sales.returnRatePercent || 0);
    decisions.push({
      id: "returns", tone: rate >= 20 ? "bad" : rate >= 10 ? "warn" : "good", icon: RotateCcw,
      question: "Are returns under control?",
      verdict: rate >= 20 ? "Critical return rate" : rate >= 10 ? "Elevated returns" : "Healthy return rate",
      detail: rate >= 10
        ? `${sales.returnedOrders} orders returned (${pct(rate)}), incurring ${money(pnl.returnLossPkr)} in return shipping loss. Strengthen COD verification.`
        : `Return rate is ${pct(rate)} across closed shipments — keep current confirmation standards active.`,
    });
  }

  // 6) Dead stock
  if (inventory.deadStockValuePkr > 0) {
    const names = (inventory.deadStock || []).slice(0, 2).map((row) => row.name).join(", ");
    decisions.push({
      id: "dead", tone: "warn", icon: Boxes,
      question: "Slow-moving capital?",
      verdict: `${money(inventory.deadStockValuePkr)} tied up`,
      detail: `${inventory.deadStock.length} stocked product${inventory.deadStock.length === 1 ? "" : "s"} had zero sales in this period${names ? ` (e.g. ${names})` : ""}. Consider bundles or clearance discounts.`,
    });
  }

  // 7) Break-even
  if (Number(settings.monthlyFixedCostsPkr || 0) > 0 && pnl.breakEvenOrders > 0) {
    const progress = clamp((sales.deliveredOrders / pnl.breakEvenOrders) * 100);
    decisions.push({
      id: "breakeven", tone: progress >= 100 ? "good" : "warn", icon: Gauge,
      question: "Fixed overhead covered?",
      verdict: progress >= 100 ? "Break-even reached" : `${Math.max(0, pnl.breakEvenOrders - sales.deliveredOrders)} orders remaining`,
      detail: `${pnl.breakEvenOrders} delivered orders needed to cover ${money(settings.monthlyFixedCostsPkr)} monthly fixed costs. Currently at ${sales.deliveredOrders}.`,
      progress,
    });
  }

  // 8) Profit allocation
  if (pnl.allocation?.allocatablePkr > 0) {
    decisions.push({
      id: "allocation", tone: "good", icon: CircleDollarSign,
      question: "Recommended profit split?",
      verdict: "Allocation targets",
      detail: `Marketing ${money(pnl.allocation.marketingPkr)} · Owner ${money(pnl.allocation.ownerPkr)} · Inventory reserve ${money(pnl.allocation.stockPkr)}`,
      split: [
        { label: "Marketing", value: pnl.allocation.marketingPkr, cls: "fo-split-mkt" },
        { label: "Owner", value: pnl.allocation.ownerPkr, cls: "fo-split-owner" },
        { label: "Inventory", value: pnl.allocation.stockPkr, cls: "fo-split-stock" },
      ],
    });
  }

  /* ---------------- Unit Economics Breakdown (% of Revenue) ---------------- */
  const costParts = [
    { key: "cogs", label: "Cost of Goods Sold (COGS)", hint: "Unit product & manufacturing cost", value: Number(pnl.cogsPkr || 0), cls: "fo-seg-cogs" },
    { key: "courier", label: "Shipping & Carrier Fees", hint: "Courier delivery charges", value: Number(pnl.courierCostPkr || 0), cls: "fo-seg-courier" },
    { key: "tax", label: "Carrier Taxes & Withholding", hint: "GST and settlement deductions", value: Number(pnl.gstPkr || 0) + Number(pnl.taxPkr || 0), cls: "fo-seg-tax" },
    { key: "returns", label: "Return Logistics Loss", hint: "RTO & reverse shipping fees", value: Number(pnl.returnLossPkr || 0), cls: "fo-seg-returns" },
    { key: "ops", label: "Operating Expenses", hint: "Packaging, rent, payroll, ads", value: Number(pnl.operatingExpensesPkr || 0), cls: "fo-seg-ops" },
  ];
  const totalCosts = costParts.reduce((sum, part) => sum + part.value, 0);
  const profitPositive = pnl.netProfitPkr > 0;
  const barBase = profitPositive ? Number(pnl.revenuePkr || 0) : Math.max(totalCosts, 1);
  const segments = [
    ...costParts.filter((part) => part.value > 0),
    ...(profitPositive ? [{ key: "profit", label: "Net Profit", hint: "Retained earnings", value: pnl.netProfitPkr, cls: "fo-seg-profit" }] : []),
  ];

  /* ---------------- Trend ---------------- */
  const trendRows = trend.slice(-6);
  const trendMax = Math.max(1, ...trendRows.map((row) => Math.max(Math.abs(row.revenuePkr || 0), Math.abs(row.netProfitPkr || 0))));
  const thisMonth = trend[trend.length - 1];
  const lastMonth = trend[trend.length - 2];

  /* ---------------- Products & categories ---------------- */
  const winners = products.filter((row) => row.profitPkr > 0).slice(0, 5);
  const winnerSet = new Set(winners);
  const watchList = [...products]
    .filter((row) => row.units > 0 && !winnerSet.has(row))
    .sort((a, b) => a.marginPercent - b.marginPercent)
    .slice(0, 5);
  const categoryProfitTotal = categories.reduce((sum, row) => sum + Math.max(0, row.profitPkr), 0);

  /* ---------------- Pipeline ---------------- */
  const statusTotal = sales.statusBreakdown.reduce((sum, row) => sum + row.count, 0);
  const cashFlowMax = Math.max(1, cash.inPkr, cash.outPkr);

  return (
    <div className="fo-root">
      {/* ================= HERO: Business health verdict ================= */}
      <section className={`fo-hero fo-hero-${health.status}`}>
        <div className="fo-heroTop">
          <div className="fo-heroVerdict">
            <span className={`fo-statusPill fo-statusPill-${health.status}`}>
              <StatusIcon size={14} /> {statusText.label}
            </span>
            <h2>{headline}</h2>
            <p>{subline}</p>
            <div className="fo-checks">
              {health.checks.map((check) => (
                <span key={check.key} className={`fo-check ${check.ok ? "ok" : "bad"}`}>
                  {check.ok ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                  {check.label}
                </span>
              ))}
            </div>
          </div>
          <div className="fo-heroScore">
            <ScoreRing score={health.score} status={health.status} />
            <span>Business Health</span>
            <small>{periodLabel}</small>
          </div>
        </div>

        <div className="fo-answerGrid">
          <button type="button" className="fo-answer" onClick={() => onNavigate("pnl")}>
            <span className="fo-answerQ"><TrendingUp size={14} /> Net Profit</span>
            <b className={pnl.netProfitPkr < 0 ? "neg" : ""}>{money(pnl.netProfitPkr)}</b>
            <small>{hasSales ? `${pct(pnl.marginPercent)} margin on ${money(pnl.revenuePkr)} revenue` : "No delivered sales yet"}</small>
          </button>
          <button type="button" className="fo-answer" onClick={() => onNavigate("cash")}>
            <span className="fo-answerQ"><WalletCards size={14} /> Liquid Cash on Hand</span>
            <b className={cash.availableCashPkr < 0 ? "neg" : ""}>{money(cash.availableCashPkr)}</b>
            <small>Across {sortedAccounts.length} active account{sortedAccounts.length === 1 ? "" : "s"}</small>
          </button>
          <button type="button" className="fo-answer" onClick={() => onNavigate("payments")}>
            <span className="fo-answerQ"><CalendarClock size={14} /> 30-Day Cash Forecast</span>
            <b className={cash.expectedClosingCashPkr < 0 ? "neg" : ""}>{money(cash.expectedClosingCashPkr)}</b>
            <small>+{compactMoney(postex.receivablePkr)} COD · −{compactMoney(suppliers.dueIn30DaysPkr)} bills</small>
          </button>
          <div className={`fo-answer fo-answerHighlight ${safeToSpend > 0 ? "" : "zero"}`}>
            <span className="fo-answerQ"><PiggyBank size={14} /> Safe Spend Capacity</span>
            <b>{money(safeToSpend)}</b>
            <small>{threshold ? `After ${compactMoney(threshold)} reserve` : "After 30-day payables"}</small>
          </div>
        </div>
      </section>

      {/* ================= Quick numbers ================= */}
      <section className="fo-quickGrid">
        <button type="button" className="fo-quick" onClick={() => onNavigate("pnl")}>
          <span className="fo-quickIcon tone-green"><ShoppingBag size={16} /></span>
          <div><small>Delivered Revenue</small><b>{money(sales.grossRevenuePkr)}</b><em>{sales.deliveredOrders} orders</em></div>
        </button>
        <div className="fo-quick">
          <span className="fo-quickIcon tone-blue"><Package size={16} /></span>
          <div><small>Units Sold</small><b>{sales.unitsSold}</b><em>{money(sales.averageOrderValuePkr)} AOV</em></div>
        </div>
        <button type="button" className="fo-quick" onClick={() => onNavigate("payments")}>
          <span className="fo-quickIcon tone-amber"><Truck size={16} /></span>
          <div><small>Courier COD Receivable</small><b>{money(postex.receivablePkr)}</b><em>Delivered, payout pending</em></div>
        </button>
        <button type="button" className="fo-quick" onClick={() => onNavigate("advances", { filter: "advance_all" })}>
          <span className="fo-quickIcon tone-violet"><Banknote size={16} /></span>
          <div><small>Customer Advances</small><b>{money(advances.cashPostedPkr || 0)}</b><em>{paymentScenarios.needsVerificationCount ? `${paymentScenarios.needsVerificationCount} to verify` : "All verified"}</em></div>
        </button>
        <div className="fo-quick">
          <span className={`fo-quickIcon ${sales.returnedOrders ? "tone-red" : "tone-green"}`}><RotateCcw size={16} /></span>
          <div><small>Returns</small><b>{sales.returnedOrders}</b><em>{pct(sales.returnRatePercent)} · {compactMoney(pnl.returnLossPkr)} loss</em></div>
        </div>
        <button type="button" className="fo-quick" onClick={() => onNavigate("bills", { filter: "open" })}>
          <span className={`fo-quickIcon ${suppliers.overdue.length ? "tone-red" : "tone-slate"}`}><Landmark size={16} /></span>
          <div><small>Supplier Payables</small><b>{money(suppliers.payablePkr)}</b><em>{suppliers.overdue.length ? `${suppliers.overdue.length} overdue` : "No overdue bills"}</em></div>
        </button>
      </section>

      {/* ================= Action center + Decisions ================= */}
      <section className="fo-twoCol fo-twoCol-actions">
        <div className="fo-card">
          <SectionHead
            icon={Flame}
            eyebrow="Priority Queue"
            title="Action Required"
            subtitle={actionItems.length ? `${actionItems.length} item${actionItems.length === 1 ? "" : "s"} pending${urgentCount ? ` · ${urgentCount} urgent` : ""} — highest priority first.` : "All financial controls are reconciled."}
          />
          {actionItems.length === 0 ? (
            <div className="fo-allClear">
              <span><CheckCircle2 size={26} /></span>
              <b>All caught up — zero pending financial actions.</b>
              <p>Payments are verified, supplier bills are current, and ledger accounts are linked.</p>
            </div>
          ) : (
            <ul className="fo-actionList">
              {actionItems.map((item) => {
                const Icon = item.icon || Info;
                return (
                  <li key={item.id} className={`fo-action fo-action-${item.level}`}>
                    <span className="fo-actionIcon"><Icon size={16} /></span>
                    <div className="fo-actionBody">
                      <div className="fo-actionTitle">
                        <b>{item.title}</b>
                        {item.amount ? <span className={`fo-amountChip ${item.amount < 0 ? "neg" : ""}`}>{money(item.amount)}</span> : null}
                      </div>
                      {item.detail ? <p>{item.detail}</p> : null}
                    </div>
                    {item.cta ? (
                      <button type="button" className="fo-actionBtn" onClick={item.onClick} disabled={item.disabled}>
                        {item.cta} <ArrowRight size={13} />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="fo-card">
          <SectionHead
            icon={Lightbulb}
            eyebrow="Financial Insights"
            title="Executive Recommendations"
            subtitle="Automated operational decisions computed directly from your live ledger and orders."
          />
          <div className="fo-decisionGrid">
            {decisions.map((d) => {
              const Icon = d.icon;
              const splitTotal = d.split ? d.split.reduce((sum, s) => sum + Number(s.value || 0), 0) || 1 : 1;
              return (
                <div key={d.id} className={`fo-decision fo-decision-${d.tone}`}>
                  <div className="fo-decisionHead">
                    <span className="fo-decisionIcon"><Icon size={15} /></span>
                    <span className="fo-decisionQ">{d.question}</span>
                    {d.badge ? <span className="fo-decisionBadge">{d.badge}</span> : null}
                  </div>
                  <b className="fo-decisionVerdict">{d.verdict}</b>
                  <p>{d.detail}</p>
                  {typeof d.progress === "number" ? (
                    <div className="fo-progress"><span style={{ width: `${d.progress}%` }} /></div>
                  ) : null}
                  {d.split ? (
                    <div className="fo-split">
                      {d.split.map((s) => (
                        <span key={s.label} className={s.cls} style={{ width: `${(Number(s.value || 0) / splitTotal) * 100}%` }} title={`${s.label}: ${money(s.value)}`} />
                      ))}
                    </div>
                  ) : null}
                  {d.cta ? <LinkButton onClick={d.cta.onClick}>{d.cta.label}</LinkButton> : null}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ================= Unit economics breakdown + 6-Month Trend ================= */}
      <section className="fo-twoCol">
        <div className="fo-card">
          <SectionHead
            icon={Sparkles}
            eyebrow="Unit Economics"
            title="Revenue Cost Breakdown"
            subtitle={hasSales ? "Share of every delivered revenue unit allocated across COGS, shipping, overhead, and profit." : "Breakdown appears once delivered sales are recorded."}
            right={<LinkButton onClick={() => onNavigate("pnl")}>Full P&amp;L</LinkButton>}
          />
          {hasSales ? (
            <>
              <div className="fo-stackBar" role="img" aria-label="Revenue breakdown">
                {segments.map((seg) => (
                  <span
                    key={seg.key}
                    className={seg.cls}
                    style={{ width: `${clamp((seg.value / barBase) * 100)}%` }}
                    title={`${seg.label}: ${money(seg.value)}`}
                  />
                ))}
              </div>
              {!profitPositive ? (
                <div className="fo-lossNote">
                  <AlertTriangle size={14} />
                  Total costs ({money(totalCosts)}) exceed revenue ({money(pnl.revenuePkr)}) by {money(totalCosts - pnl.revenuePkr)}.
                </div>
              ) : null}
              <ul className="fo-breakList">
                {segments.map((seg) => (
                  <li key={seg.key} className={seg.key === "profit" ? "fo-breakProfit" : ""}>
                    <span className={`fo-dot ${seg.cls}`} />
                    <div className="fo-breakLabel">
                      <b>{seg.label}</b>
                      <small>{seg.hint}</small>
                    </div>
                    <div className="fo-breakValue">
                      <b>{Math.round((seg.value / pnl.revenuePkr) * 100)}%</b>
                      <small>{money(seg.value)}</small>
                    </div>
                  </li>
                ))}
                {!profitPositive ? (
                  <li className="fo-breakLoss">
                    <span className="fo-dot fo-seg-returns" />
                    <div className="fo-breakLabel"><b>Net Loss</b><small>Costs exceed revenue</small></div>
                    <div className="fo-breakValue"><b>−{Math.abs(profitPer100)}%</b><small>{money(pnl.netProfitPkr)}</small></div>
                  </li>
                ) : null}
              </ul>
            </>
          ) : (
            <div className="fo-empty"><ShoppingBag size={22} /> No delivered sales in this period.</div>
          )}
        </div>

        <div className="fo-card">
          <SectionHead
            icon={TrendingUp}
            eyebrow="Growth"
            title="Last 6 Months Performance"
            subtitle="Monthly delivered revenue and net profit trajectory."
            right={<LinkButton onClick={() => onNavigate("reports")}>12-Month View</LinkButton>}
          />
          {trendRows.length ? (
            <>
              {thisMonth ? (
                <div className="fo-monthCompare">
                  <div>
                    <small>Current Month Revenue</small>
                    <b>{money(thisMonth.revenuePkr)}</b>
                    {lastMonth ? <Delta value={deltaPercent(thisMonth.revenuePkr, lastMonth.revenuePkr)} /> : null}
                  </div>
                  <div>
                    <small>Current Month Profit</small>
                    <b className={thisMonth.netProfitPkr < 0 ? "neg" : ""}>{money(thisMonth.netProfitPkr)}</b>
                    {lastMonth ? <Delta value={deltaPercent(thisMonth.netProfitPkr, lastMonth.netProfitPkr)} /> : null}
                  </div>
                  <div>
                    <small>Delivered Orders</small>
                    <b>{thisMonth.deliveredOrders}</b>
                    {lastMonth ? <Delta value={deltaPercent(thisMonth.deliveredOrders, lastMonth.deliveredOrders)} /> : null}
                  </div>
                </div>
              ) : null}
              <div className="fo-chart">
                {trendRows.map((row, index) => {
                  const isCurrent = index === trendRows.length - 1;
                  return (
                    <div key={row.month} className={`fo-chartCol ${isCurrent ? "current" : ""}`}>
                      <div className="fo-chartBars">
                        <span className="fo-barRevenue" style={{ height: `${(Math.abs(row.revenuePkr) / trendMax) * 100}%` }} title={`Revenue: ${money(row.revenuePkr)}`} />
                        <span className={`fo-barProfit ${row.netProfitPkr < 0 ? "neg" : ""}`} style={{ height: `${(Math.abs(row.netProfitPkr) / trendMax) * 100}%` }} title={`Profit: ${money(row.netProfitPkr)}`} />
                      </div>
                      <small className="fo-chartValue">{compactMoney(row.revenuePkr)}</small>
                      <span className="fo-chartMonth">{monthLabel(row.month)}</span>
                    </div>
                  );
                })}
              </div>
              <div className="fo-legend">
                <span><i className="fo-barRevenue" /> Revenue</span>
                <span><i className="fo-barProfit" /> Profit</span>
                <span><i className="fo-barProfit neg" /> Loss</span>
              </div>
            </>
          ) : (
            <div className="fo-empty">
              {trendLoading ? <><Loader2 size={20} className="fo-spin" /> Loading monthly trend...</> : <><TrendingUp size={20} /> Trend data is not available yet.</>}
            </div>
          )}
        </div>
      </section>

      {/* ================= Cash: accounts + flow ================= */}
      <section className="fo-card">
        <SectionHead
          icon={WalletCards}
          eyebrow="Treasury"
          title="Operating Accounts & Wallets"
          subtitle="Live balance per bank, wallet, or cash account with one-click expense, income, and transfer entries."
          right={<LinkButton onClick={() => onNavigate("cash")}>Full Cashbook</LinkButton>}
        />
        <div className="fo-accountGrid">
          {sortedAccounts.map((acc) => {
            const share = cash.availableCashPkr > 0 ? clamp((acc.balancePkr / cash.availableCashPkr) * 100) : 0;
            return (
              <div key={acc.id} className="fo-account">
                <div className="fo-accountHead">
                  <div>
                    <b>{acc.name}</b>
                    <small>{acc.holder || (acc.kind === "cash" ? "Physical cash" : "Operating account")}</small>
                  </div>
                  <button type="button" className="fo-accountEntries" onClick={() => onNavigate("cash", { account: acc.id })} title="View ledger entries for this account">
                    {acc.movementCount} entries <ArrowRight size={11} />
                  </button>
                </div>
                <div className={`fo-accountBalance ${acc.balancePkr < 0 ? "neg" : ""}`}>{money(acc.balancePkr)}</div>
                <div className="fo-accountShare"><span style={{ width: `${share}%` }} /></div>
                <small className="fo-accountShareText">{cash.availableCashPkr > 0 ? `${pct(share)} of liquid cash` : "—"}</small>
                <div className="fo-accountActions">
                  <button type="button" onClick={() => onOpenModal("expense", { account: acc.id, expenseType: "business_expense" })}><Plus size={12} /> Expense</button>
                  <button type="button" onClick={() => onOpenModal("income", { account: acc.id, incomeType: "other_income" })}><Plus size={12} /> Income</button>
                  <button type="button" onClick={() => onOpenModal("transfer", { account: acc.id })}><ArrowLeftRight size={12} /> Transfer</button>
                  <button type="button" onClick={() => onOpenModal("adjust_balance", { balanceAccount: acc })} title="Reconcile against actual bank or wallet balance"><Settings2 size={12} /> Balance</button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="fo-flowRow">
          <div className="fo-flowBlock">
            <h4>{periodLabel}: Cash Inflow vs Outflow</h4>
            <div className="fo-flowBar">
              <span className="fo-flowLabel">Inflow</span>
              <div className="fo-flowTrack"><span className="in" style={{ width: `${(cash.inPkr / cashFlowMax) * 100}%` }} /></div>
              <b className="pos">{money(cash.inPkr)}</b>
            </div>
            <div className="fo-flowBar">
              <span className="fo-flowLabel">Outflow</span>
              <div className="fo-flowTrack"><span className="out" style={{ width: `${(cash.outPkr / cashFlowMax) * 100}%` }} /></div>
              <b className="neg">{money(cash.outPkr)}</b>
            </div>
            <div className="fo-flowDetails">
              <div>
                <small>Sources of Inflow</small>
                <p>Courier Payouts {compactMoney(cash.postexReceiptsPkr)} · Advances {compactMoney(cash.advanceReceiptsPkr)} · Other {compactMoney(cash.otherIncomePkr)} · Owner Capital {compactMoney(cash.ownerInvestmentsPkr)}</p>
              </div>
              <div>
                <small>Uses of Cash</small>
                <p>Inventory {compactMoney(cash.inventorySpendPkr)} · OpEx {compactMoney(cash.operatingExpensesPkr)} · Suppliers {compactMoney(cash.supplierPaymentsPkr)} · Drawings {compactMoney(cash.ownerWithdrawalsPkr)}</p>
              </div>
            </div>
            <div className={`fo-netLine ${cash.netPkr < 0 ? "neg" : "pos"}`}>
              {cash.netPkr < 0 ? <TrendingDown size={15} /> : <TrendingUp size={15} />}
              Net Cash Flow: {money(cash.netPkr)} {cash.netPkr < 0 ? "(net outflow)" : "(net cash increase)"}
            </div>
          </div>

          <div className="fo-flowBlock">
            <h4>30-Day Cash Position Forecast</h4>
            <div className="fo-forecast">
              <div className="fo-forecastStep">
                <small>Current Cash</small>
                <b>{compactMoney(cash.availableCashPkr)}</b>
              </div>
              <span className="fo-forecastOp pos">+</span>
              <div className="fo-forecastStep">
                <small>COD Receivable</small>
                <b className="pos">{compactMoney(postex.receivablePkr)}</b>
              </div>
              <span className="fo-forecastOp neg">−</span>
              <div className="fo-forecastStep">
                <small>30d Payables</small>
                <b className="neg">{compactMoney(suppliers.dueIn30DaysPkr)}</b>
              </div>
              <span className="fo-forecastOp">=</span>
              <div className={`fo-forecastStep result ${cash.expectedClosingCashPkr < threshold ? "warn" : ""}`}>
                <small>Projected Cash</small>
                <b>{compactMoney(cash.expectedClosingCashPkr)}</b>
              </div>
            </div>
            <p className="fo-forecastNote">
              {cash.expectedClosingCashPkr < 0
                ? "Projected cash turns negative — negotiate supplier payment terms or accelerate carrier payout collection."
                : cash.expectedClosingCashPkr < threshold
                  ? `Projected balance falls below your ${money(threshold)} reserve — defer discretionary spend.`
                  : "Cash runway and liquidity position look strong for the next 30 days."}
            </p>
            <div className="fo-stockMini">
              <div><small>Inventory Cost Value</small><b>{compactMoney(inventory.costValuePkr)}</b></div>
              <div><small>Retail Stock Value</small><b>{compactMoney(inventory.retailValuePkr)}</b></div>
              <div><small>Unsold Dead Stock</small><b className={inventory.deadStockValuePkr ? "warn" : ""}>{compactMoney(inventory.deadStockValuePkr)}</b></div>
              <div><small>Low Stock SKUs</small><b className={inventory.lowStockCount ? "warn" : ""}>{inventory.lowStockCount}</b></div>
            </div>
          </div>
        </div>
      </section>

      {/* ================= Products ================= */}
      <section className="fo-twoCol">
        <div className="fo-card">
          <SectionHead icon={Trophy} eyebrow="Top Performers" title="Highest Profit Products" subtitle="Best margin contributors to prioritize for restocking and ad scale." />
          {winners.length ? (
            <ol className="fo-rankList">
              {winners.map((row, index) => (
                <li key={row.productId || row.name}>
                  <span className={`fo-rank r${index + 1}`}>{index + 1}</span>
                  <div className="fo-rankInfo">
                    <b>{row.name}</b>
                    <small>{row.units} sold · {money(row.revenuePkr)} revenue{Number(row.stock || 0) <= 5 ? ` · only ${row.stock} in stock` : ""}</small>
                    <div className="fo-marginBar"><span className="good" style={{ width: `${clamp(row.marginPercent)}%` }} /></div>
                  </div>
                  <div className="fo-rankValue">
                    <b className="pos">{money(row.profitPkr)}</b>
                    <small>{pct(row.marginPercent)} margin</small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="fo-empty"><Trophy size={20} /> No profitable delivered products in this period yet.</div>
          )}
        </div>

        <div className="fo-card">
          <SectionHead icon={Target} eyebrow="Margin Watchlist" title="Low Margin Products" subtitle="Review pricing, discounts, or supplier costs on these items." />
          {watchList.length ? (
            <ol className="fo-rankList">
              {watchList.map((row) => (
                <li key={row.productId || row.name}>
                  <span className={`fo-rank ${row.profitPkr < 0 ? "bad" : "warn"}`}>{row.profitPkr < 0 ? "!" : "↓"}</span>
                  <div className="fo-rankInfo">
                    <b>{row.name}</b>
                    <small>{row.units} sold · {money(row.revenuePkr)} revenue{!row.costKnown ? " · cost missing" : ""}</small>
                    <div className="fo-marginBar"><span className={row.profitPkr < 0 ? "bad" : "warn"} style={{ width: `${Math.max(4, clamp(row.marginPercent))}%` }} /></div>
                  </div>
                  <div className="fo-rankValue">
                    <b className={row.profitPkr < 0 ? "neg" : ""}>{money(row.profitPkr)}</b>
                    <small>{pct(row.marginPercent)} margin</small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="fo-empty fo-emptyGood"><CheckCircle2 size={20} /> All selling products maintain healthy margins.</div>
          )}
        </div>
      </section>

      {/* ================= Categories + Pipeline ================= */}
      <section className="fo-twoCol">
        <div className="fo-card">
          <SectionHead icon={Boxes} eyebrow="Categories" title="Profit by Category" subtitle="Share of gross profit contributed by each product category." />
          {categories.length ? (
            <ul className="fo-shareList">
              {categories.map((row) => {
                const share = categoryProfitTotal ? clamp((Math.max(0, row.profitPkr) / categoryProfitTotal) * 100) : 0;
                return (
                  <li key={row.category}>
                    <div className="fo-shareHead">
                      <b>{row.category}</b>
                      <span><b className={row.profitPkr < 0 ? "neg" : "pos"}>{money(row.profitPkr)}</b> · {pct(share)} share · {pct(row.marginPercent)} margin · {row.units} units</span>
                    </div>
                    <div className="fo-shareTrack"><span style={{ width: `${share}%` }} /></div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="fo-empty"><Boxes size={20} /> No category profit data available yet.</div>
          )}
        </div>

        <div className="fo-card">
          <SectionHead
            icon={Truck}
            eyebrow="Fulfillment Pipeline"
            title="Order Status Breakdown"
            subtitle="Revenue is recognized upon delivery. In-transit orders appear in the pipeline until delivered."
          />
          {statusTotal ? (
            <ul className="fo-pipeList">
              {sales.statusBreakdown.map((row) => {
                const share = (row.count / statusTotal) * 100;
                const key = String(row.status || "").toLowerCase();
                const tone = key.includes("deliver") ? "good" : key.includes("return") || key.includes("cancel") ? "bad" : key.includes("transit") || key.includes("dispatch") || key.includes("book") ? "info" : "neutral";
                return (
                  <li key={row.status} className={`fo-pipe-${tone}`}>
                    <div className="fo-pipeHead">
                      <b>{row.status}</b>
                      <span>{row.count} orders · {pct(share)}</span>
                    </div>
                    <div className="fo-pipeTrack"><span style={{ width: `${Math.max(2, share)}%` }} /></div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="fo-empty"><Truck size={20} /> No orders in this period.</div>
          )}
          {sales.pipelineOrders ? (
            <div className="fo-pipeNote">
              <Info size={14} /> {sales.pipelineOrders} active order{sales.pipelineOrders === 1 ? "" : "s"} ({money(sales.pipelineValuePkr)}) are in progress and will recognize revenue upon delivery.
            </div>
          ) : null}
        </div>
      </section>

      {/* ================= Payment scenarios ================= */}
      <section className="fo-card">
        <SectionHead
          icon={Banknote}
          eyebrow="Payment Mix"
          title="Order Payment Breakdown"
          subtitle="Split across fully prepaid orders, partial advance + COD, and pure Cash on Delivery."
          right={<LinkButton onClick={() => onNavigate("advances", { filter: "all" })}>All Payments</LinkButton>}
        />
        <div className="fo-payGrid">
          <div className="fo-pay tone-green">
            <span className="fo-payTag">100% Prepaid</span>
            <b>{money(paymentScenarios.fullAdvanceTotalPkr)}</b>
            <small>{paymentScenarios.fullAdvanceCount} orders</small>
            <div className="fo-payRows">
              <span>Verified <b>{compactMoney(paymentScenarios.fullAdvanceVerifiedPkr)}</b></span>
              <span>Pending <b>{compactMoney(paymentScenarios.fullAdvancePendingPkr)}</b></span>
            </div>
          </div>
          <div className="fo-pay tone-blue">
            <span className="fo-payTag">Advance + COD</span>
            <b>{money(paymentScenarios.deliveryAdvanceVerifiedPkr)}</b>
            <small>{paymentScenarios.deliveryAdvanceCount} orders · advance received</small>
            <div className="fo-payRows">
              <span>COD Due <b>{compactMoney(paymentScenarios.deliveryAdvanceCodRemainingPkr)}</b></span>
              <span>Pending <b>{compactMoney(paymentScenarios.deliveryAdvancePendingPkr)}</b></span>
            </div>
          </div>
          <div className="fo-pay tone-slate">
            <span className="fo-payTag">Pure COD</span>
            <b>{money(paymentScenarios.codOnlyTotalPkr)}</b>
            <small>{paymentScenarios.codOnlyCount} orders</small>
            <div className="fo-payRows">
              <span>Delivered <b>{compactMoney(paymentScenarios.codOnlyDeliveredPkr)}</b></span>
              <span>In Pipeline <b>{compactMoney(paymentScenarios.codOnlyInPipelinePkr)}</b></span>
            </div>
          </div>
          <button
            type="button"
            className={`fo-pay ${paymentScenarios.needsVerificationCount ? "tone-amber" : "tone-green"} fo-payAction`}
            onClick={() => onNavigate("verify")}
          >
            <span className="fo-payTag">Verification</span>
            <b>{paymentScenarios.needsVerificationCount} orders</b>
            <small>{paymentScenarios.needsVerificationCount ? `${money(paymentScenarios.needsVerificationPkr)} pending review` : "All advances verified"}</small>
            <div className="fo-payRows">
              <span>{paymentScenarios.needsVerificationCount ? "Verify payments" : "All clear"} <ArrowRight size={12} /></span>
            </div>
          </button>
        </div>
      </section>
    </div>
  );
}
