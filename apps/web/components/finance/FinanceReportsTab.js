"use client";

import { useEffect, useState } from "react";
import { Download, Plus, Printer } from "lucide-react";
import { clamp, downloadCsv, formatDate, money, monthLabel, pct } from "./financeUtils";

export default function FinanceReportsTab({ report, trend = [], busy, onOpenModal, onSaveSettings }) {
  const { pnl, cash, marketing, products = [], settings = {} } = report;
  const [productView, setProductView] = useState("top"); // "top" | "low"
  const [marketingPct, setMarketingPct] = useState(settings.marketingPercent ?? 25);
  const [ownerPct, setOwnerPct] = useState(settings.ownerPercent ?? 30);

  useEffect(() => {
    setMarketingPct(settings.marketingPercent ?? 25);
    setOwnerPct(settings.ownerPercent ?? 30);
  }, [settings.marketingPercent, settings.ownerPercent]);

  const stockPct = Math.max(0, 100 - Number(marketingPct || 0) - Number(ownerPct || 0));
  const trendMax = Math.max(1, ...trend.map((r) => Math.max(Math.abs(r.revenuePkr || 0), Math.abs(r.netProfitPkr || 0))));

  const topProducts = [...products].filter((p) => p.units > 0).sort((a, b) => b.profitPkr - a.profitPkr).slice(0, 10);
  const lowProducts = [...products].filter((p) => p.units > 0).sort((a, b) => a.marginPercent - b.marginPercent).slice(0, 10);
  const displayedProducts = productView === "top" ? topProducts : lowProducts;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* 12-Month Trend + Expense Breakdown */}
      <section className="fin-grid2">
        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>12-Month Trend</h3>
              <p>Monthly delivered revenue vs net profit</p>
            </div>
          </div>
          {trend.length > 0 ? (
            <>
              <div className="fin-chart" style={{ height: "165px" }}>
                {trend.map((row) => (
                  <div key={row.month} className="fin-chartCol">
                    <div className="fin-chartBars">
                      <span
                        className="fin-bar fin-bar-rev"
                        style={{ height: `${Math.max(4, (Math.abs(row.revenuePkr) / trendMax) * 100)}%` }}
                        title={`Revenue: ${money(row.revenuePkr)}`}
                      />
                      <span
                        className={`fin-bar ${row.netProfitPkr < 0 ? "fin-bar-loss" : "fin-bar-profit"}`}
                        style={{ height: `${Math.max(4, (Math.abs(row.netProfitPkr) / trendMax) * 100)}%` }}
                        title={`Net Profit: ${money(row.netProfitPkr)}`}
                      />
                    </div>
                    <span className="fin-chartLabel">{monthLabel(row.month)}</span>
                  </div>
                ))}
              </div>
              <div className="fin-chartLegend">
                <span><i className="fin-bar-rev" /> Revenue</span>
                <span><i className="fin-bar-profit" /> Profit</span>
                <span><i className="fin-bar-loss" /> Loss</span>
              </div>
            </>
          ) : (
            <div style={{ padding: "36px 12px", textAlign: "center", color: "#5b6478", fontSize: "13px" }}>
              Loading 12-month trend...
            </div>
          )}
        </div>

        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Expense Breakdown</h3>
              <p>Cash outflows by category</p>
            </div>
          </div>
          {(cash.expenseByCategory || []).length === 0 ? (
            <div style={{ padding: "36px 12px", textAlign: "center", color: "#5b6478", fontSize: "13px" }}>
              No expenses recorded in this period.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "11px" }}>
              {cash.expenseByCategory.slice(0, 8).map((row) => {
                const share = cash.outPkr > 0 ? clamp((row.amountPkr / cash.outPkr) * 100) : 0;
                return (
                  <div key={row.category}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", marginBottom: "4px" }}>
                      <b>{row.category}</b>
                      <span className="fin-num">
                        <b>{money(row.amountPkr)}</b> <span className="fin-muted">({Math.round(share)}%)</span>
                      </span>
                    </div>
                    <div className="fin-meterTrack">
                      <span className="fin-meterFill fin-meterFill-brand" style={{ width: `${share}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Product Performance */}
      <section className="fin-card fin-card-flush">
        <div className="fin-cardHead">
          <div>
            <h3>Product Profitability</h3>
            <p>Margin and profit contribution per SKU</p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            <div className="fin-pills">
              <button type="button" className={`fin-pill ${productView === "top" ? "active" : ""}`} onClick={() => setProductView("top")}>
                Top Profitable
              </button>
              <button type="button" className={`fin-pill ${productView === "low" ? "active" : ""}`} onClick={() => setProductView("low")}>
                Low Margin
              </button>
            </div>
            <button type="button" className="fin-btn fin-btn-sm" onClick={() => downloadCsv("products", products, report)}>
              <Download size={13} /> CSV
            </button>
          </div>
        </div>
        <div className="fin-tableWrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Product</th>
                <th className="fin-alignRight">Units</th>
                <th className="fin-alignRight">Revenue</th>
                <th className="fin-alignRight">Profit</th>
                <th className="fin-alignRight">Margin</th>
              </tr>
            </thead>
            <tbody>
              {displayedProducts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="fin-emptyCell">No delivered product sales in this period.</td>
                </tr>
              ) : (
                displayedProducts.map((row) => (
                  <tr key={row.productId || row.name}>
                    <td>
                      <b>{row.name}</b>
                      {row.category ? <span className="fin-muted" style={{ fontSize: "11.5px", marginLeft: "6px" }}>· {row.category}</span> : null}
                    </td>
                    <td className="fin-alignRight fin-num">{row.units}</td>
                    <td className="fin-alignRight fin-num">{money(row.revenuePkr)}</td>
                    <td className={`fin-alignRight fin-num ${row.profitPkr < 0 ? "fin-neg" : "fin-pos"}`} style={{ fontWeight: 700 }}>
                      {money(row.profitPkr)}
                    </td>
                    <td className="fin-alignRight">
                      <span className={`fin-badge ${row.profitPkr < 0 ? "fin-badge-bad" : ""}`}>{pct(row.marginPercent)}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Marketing ROI + Profit Allocation & Tax */}
      <section className="fin-grid2">
        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Marketing ROI</h3>
              <p>Ad spend, ROAS, and customer acquisition cost</p>
            </div>
            <button type="button" className="fin-btn fin-btn-sm" onClick={() => onOpenModal("campaign")}>
              <Plus size={13} /> Log Campaign
            </button>
          </div>
          <div className="fin-statement" style={{ marginBottom: marketing.campaigns?.length ? "14px" : 0 }}>
            <div className="fin-stmtRow"><span>Ad Spend</span><b className="fin-num">{money(marketing.spendPkr)}</b></div>
            <div className="fin-stmtRow"><span>Attributed Sales</span><b className="fin-num">{money(marketing.attributedSalesPkr)}</b></div>
            <div className="fin-stmtRow"><span>ROAS</span><b className="fin-num">{marketing.roas ? `${marketing.roas}x` : "—"}</b></div>
            <div className="fin-stmtRow strong"><span>CAC</span><b className="fin-num">{marketing.cacPkr ? money(marketing.cacPkr) : "—"}</b></div>
          </div>

          {marketing.campaigns?.length > 0 && (
            <div className="fin-tableWrap" style={{ margin: "0 -20px -18px" }}>
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Platform</th>
                    <th className="fin-alignRight">Spend</th>
                    <th className="fin-alignRight">ROAS</th>
                  </tr>
                </thead>
                <tbody>
                  {marketing.campaigns.slice(0, 6).map((c) => (
                    <tr key={c.id}>
                      <td>
                        <b>{c.name}</b>
                        <div className="fin-muted" style={{ fontSize: "11px" }}>{formatDate(c.occurred_on)}</div>
                      </td>
                      <td className="fin-muted">{c.platform}</td>
                      <td className="fin-alignRight fin-num">{money(c.spend_pkr)}</td>
                      <td className="fin-alignRight">
                        <span className="fin-badge fin-badge-good">
                          {Number(c.spend_pkr) > 0 ? `${(Number(c.attributed_sales_pkr || 0) / Number(c.spend_pkr)).toFixed(2)}x` : "—"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Profit Split &amp; Carrier Taxes</h3>
              <p>Target allocation of net profit + withheld tax summary</p>
            </div>
          </div>

          <div className="fin-statement">
            <div className="fin-stmtRow"><span>Allocatable Net Profit</span><b className="fin-num">{money(pnl.allocation?.allocatablePkr || 0)}</b></div>
            <div className="fin-stmtRow"><span>Marketing ({pct(settings.marketingPercent)})</span><b className="fin-num">{money(pnl.allocation?.marketingPkr || 0)}</b></div>
            <div className="fin-stmtRow"><span>Owner ({pct(settings.ownerPercent)})</span><b className="fin-num">{money(pnl.allocation?.ownerPkr || 0)}</b></div>
            <div className="fin-stmtRow"><span>Inventory Reserve ({pct(settings.stockPercent)})</span><b className="fin-num">{money(pnl.allocation?.stockPkr || 0)}</b></div>
            <div className="fin-stmtRow strong"><span>Carrier GST + Withholding Tax</span><b className="fin-num">{money(Number(pnl.gstPkr || 0) + Number(pnl.taxPkr || 0))}</b></div>
          </div>

          <form
            style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid #e6e9f2", display: "flex", gap: "8px", alignItems: "flex-end", flexWrap: "wrap" }}
            onSubmit={(e) => {
              e.preventDefault();
              const m = Math.min(100, Math.max(0, Number(marketingPct || 0)));
              const o = Math.min(100 - m, Math.max(0, Number(ownerPct || 0)));
              onSaveSettings({ marketing_percent: m, owner_percent: o });
            }}
          >
            <div className="fin-field" style={{ flex: "1 1 85px" }}>
              <label>Marketing %</label>
              <input type="number" min="0" max="100" value={marketingPct} onChange={(e) => setMarketingPct(e.target.value)} />
            </div>
            <div className="fin-field" style={{ flex: "1 1 85px" }}>
              <label>Owner %</label>
              <input type="number" min="0" max="100" value={ownerPct} onChange={(e) => setOwnerPct(e.target.value)} />
            </div>
            <div className="fin-field" style={{ flex: "1 1 85px" }}>
              <label>Stock %</label>
              <input type="text" readOnly value={`${stockPct}%`} style={{ background: "#f8f9fc" }} />
            </div>
            <button type="submit" className="fin-btn fin-btn-primary" disabled={busy}>
              Save Split
            </button>
          </form>
        </div>
      </section>

      {/* Exports Bar */}
      <section className="fin-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
        <div>
          <b style={{ fontSize: "14px" }}>Exports &amp; Statements</b>
          <div className="fin-muted" style={{ fontSize: "12.5px" }}>Download clean CSV files or print the current period statement</div>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => downloadCsv("transactions", report.transactions || [], report)}>
            <Download size={13} /> Cash Ledger CSV
          </button>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => downloadCsv("orders", report.orders || [], report)}>
            <Download size={13} /> Order Profit CSV
          </button>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => downloadCsv("products", products, report)}>
            <Download size={13} /> Product Profit CSV
          </button>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => window.print()}>
            <Printer size={13} /> Print Statement
          </button>
        </div>
      </section>
    </div>
  );
}
