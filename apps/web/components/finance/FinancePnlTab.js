"use client";

import { useEffect, useState } from "react";
import { Download, Search, Settings2 } from "lucide-react";
import { downloadCsv, formatDate, money, pct } from "./financeUtils";

function StmtRow({ label, value, help, strong = false, sign = "" }) {
  const tone = sign === "+" ? "fin-pos" : sign === "-" ? "fin-neg" : "";
  return (
    <div className={`fin-stmtRow ${strong ? "strong" : ""}`}>
      <div>
        <span>{label}</span>
        {help ? <small>{help}</small> : null}
      </div>
      <b className={`fin-num ${tone}`}>
        {sign === "-" ? "− " : sign === "+" ? "+ " : ""}{value}
      </b>
    </div>
  );
}

export default function FinancePnlTab({
  report,
  orderProfitFilter,
  setOrderProfitFilter,
  orderProfitSearch,
  setOrderProfitSearch,
  busy,
  onSaveSettings,
}) {
  const { pnl, sales, orders = [], settings = {} } = report;
  const [editingSettings, setEditingSettings] = useState(false);
  const [monthlyFixed, setMonthlyFixed] = useState(settings.monthlyFixedCostsPkr || 0);
  const [lowCash, setLowCash] = useState(settings.lowCashThresholdPkr || 0);

  useEffect(() => {
    setMonthlyFixed(settings.monthlyFixedCostsPkr || 0);
    setLowCash(settings.lowCashThresholdPkr || 0);
  }, [settings.monthlyFixedCostsPkr, settings.lowCashThresholdPkr]);

  const filteredOrders = orders.filter((row) => {
    if (orderProfitFilter === "loss" && !(row.netProfitPkr < 0)) return false;
    if (orderProfitFilter === "estimated" && !row.costEstimated) return false;
    if (orderProfitSearch.trim()) {
      const q = orderProfitSearch.trim().toLowerCase();
      const hay = `${row.orderNumber || ""} ${row.customer || ""} ${row.city || ""} ${row.trackingNumber || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const lossCount = orders.filter((o) => o.netProfitPkr < 0).length;
  const estCount = orders.filter((o) => o.costEstimated).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <section className="fin-grid2-wide">
        {/* P&L Statement */}
        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Profit &amp; Loss Statement</h3>
              <p>Delivered orders only · Unit COGS locked at delivery</p>
            </div>
            <span className={`fin-badge ${pnl.netProfitPkr >= 0 ? "fin-badge-good" : "fin-badge-bad"}`}>
              {pct(pnl.marginPercent)} Net Margin
            </span>
          </div>

          <div className="fin-statement">
            <StmtRow label="Delivered Revenue" value={money(pnl.revenuePkr)} sign="+" help={`${sales.deliveredOrders} delivered orders`} />
            <StmtRow
              label="Cost of Goods Sold (COGS)"
              value={money(pnl.cogsPkr)}
              sign="-"
              help={pnl.estimatedCogsOrderCount ? `${pnl.estimatedCogsOrderCount} orders estimated` : "All unit costs locked"}
            />
            <StmtRow label="Gross Profit" value={money(pnl.grossProfitPkr)} strong />
            <StmtRow label="Carrier Delivery Charges" value={money(pnl.courierCostPkr)} sign="-" />
            <StmtRow label="Carrier GST & Withholding Tax" value={money(Number(pnl.gstPkr || 0) + Number(pnl.taxPkr || 0))} sign="-" />
            <StmtRow label="Return Delivery Loss" value={money(pnl.returnLossPkr)} sign="-" />
            <StmtRow label="Operating Expenses" value={money(pnl.operatingExpensesPkr)} sign="-" />
            <StmtRow
              label="Net Profit"
              value={money(Math.abs(pnl.netProfitPkr))}
              strong
              sign={pnl.netProfitPkr >= 0 ? "+" : "-"}
            />
          </div>
        </div>

        {/* Unit Economics & Settings */}
        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Unit Economics &amp; Targets</h3>
              <p>Contribution margin and monthly break-even</p>
            </div>
            <button
              type="button"
              className="fin-btn fin-btn-sm"
              onClick={() => setEditingSettings((v) => !v)}
            >
              <Settings2 size={13} /> {editingSettings ? "Close" : "Edit Costs"}
            </button>
          </div>

          <div className="fin-statement">
            <StmtRow label="Contribution per Order" value={money(pnl.contributionPerOrderPkr)} help="Revenue − COGS − shipping − taxes" />
            <StmtRow label="Average Order Value" value={money(sales.averageOrderValuePkr)} />
            <StmtRow label="Monthly Fixed Costs" value={money(settings.monthlyFixedCostsPkr)} help="Rent, payroll, utilities, software" />
            <StmtRow label="Low Cash Reserve Alert" value={money(settings.lowCashThresholdPkr)} />
            <StmtRow label="Break-even Orders / Month" value={pnl.breakEvenOrders || "—"} strong />
          </div>

          {editingSettings && (
            <form
              style={{ marginTop: "14px", paddingTop: "14px", borderTop: "1px solid #e6e9f2", display: "flex", flexDirection: "column", gap: "10px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                const saved = await onSaveSettings({
                  monthly_fixed_costs_pkr: Math.max(0, Number(monthlyFixed || 0)),
                  low_cash_threshold_pkr: Math.max(0, Number(lowCash || 0)),
                });
                if (saved) setEditingSettings(false);
              }}
            >
              <div className="fin-fieldGrid">
                <div className="fin-field">
                  <label>Monthly Fixed Costs</label>
                  <input type="number" min="0" value={monthlyFixed} onChange={(e) => setMonthlyFixed(e.target.value)} />
                </div>
                <div className="fin-field">
                  <label>Low Cash Alert Threshold</label>
                  <input type="number" min="0" value={lowCash} onChange={(e) => setLowCash(e.target.value)} />
                </div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                <button type="button" className="fin-btn fin-btn-sm" onClick={() => setEditingSettings(false)}>Cancel</button>
                <button type="submit" className="fin-btn fin-btn-primary fin-btn-sm" disabled={busy}>
                  {busy ? "Saving..." : "Save"}
                </button>
              </div>
            </form>
          )}
        </div>
      </section>

      {/* Order-wise Profitability */}
      <section className="fin-card fin-card-flush">
        <div className="fin-cardHead">
          <div>
            <h3>Order Profitability</h3>
            <p>{filteredOrders.length} of {orders.length} delivered orders</p>
          </div>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => downloadCsv("orders", filteredOrders, report)}>
            <Download size={13} /> Export CSV
          </button>
        </div>

        <div className="fin-filterBar">
          <div className="fin-searchWrap">
            <Search size={14} />
            <input
              type="text"
              className="fin-input fin-input-sm"
              placeholder="Search order #, customer, city..."
              value={orderProfitSearch}
              onChange={(e) => setOrderProfitSearch(e.target.value)}
            />
          </div>
          <div className="fin-pills">
            {[
              ["all", `All (${orders.length})`],
              ["loss", `Loss Making (${lossCount})`],
              ["estimated", `Estimated Cost (${estCount})`],
            ].map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`fin-pill ${orderProfitFilter === val ? "active" : ""}`}
                onClick={() => setOrderProfitFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="fin-tableWrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer</th>
                <th>Delivered</th>
                <th className="fin-alignRight">Sale</th>
                <th className="fin-alignRight">Cost</th>
                <th className="fin-alignRight">Courier + Tax</th>
                <th className="fin-alignRight">Net Profit</th>
                <th className="fin-alignRight">Margin</th>
              </tr>
            </thead>
            <tbody>
              {filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="fin-emptyCell">No delivered orders match this filter.</td>
                </tr>
              ) : (
                filteredOrders.slice(0, 80).map((row) => (
                  <tr key={row.id} className={row.netProfitPkr < 0 ? "is-loss" : ""}>
                    <td><b>{row.orderNumber ? `#${row.orderNumber}` : String(row.id).slice(0, 8)}</b></td>
                    <td>
                      <b>{row.customer}</b>
                      {row.city ? <div className="fin-muted" style={{ fontSize: "11.5px" }}>{row.city}</div> : null}
                    </td>
                    <td className="fin-muted" style={{ whiteSpace: "nowrap" }}>{formatDate(row.deliveredAt)}</td>
                    <td className="fin-alignRight fin-num">{money(row.revenuePkr)}</td>
                    <td className="fin-alignRight fin-num">
                      {money(row.costPkr)}
                      {row.costEstimated ? <div className="fin-warn" style={{ fontSize: "10.5px" }}>estimated</div> : null}
                    </td>
                    <td className="fin-alignRight fin-num">{money(row.courierCostPkr + row.gstPkr + row.taxPkr)}</td>
                    <td className={`fin-alignRight fin-num ${row.netProfitPkr < 0 ? "fin-neg" : "fin-pos"}`} style={{ fontWeight: 700 }}>
                      {money(row.netProfitPkr)}
                    </td>
                    <td className="fin-alignRight">
                      <span className={`fin-badge ${row.netProfitPkr < 0 ? "fin-badge-bad" : ""}`}>{pct(row.marginPercent)}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
