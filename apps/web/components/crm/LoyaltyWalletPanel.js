"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowRightLeft,
  Award,
  CheckCircle2,
  Coins,
  Plus,
  RefreshCw,
  Sliders,
  Wallet,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function money(minor, currency = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, currency);
}

export default function LoyaltyWalletPanel() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [summary, setSummary] = useState({
    totalCreditOutstandingMinor: 0,
    totalPointsOutstanding: 0,
    activeWalletsCount: 0,
    currencyCode: "USD",
  });
  const [wallets, setWallets] = useState([]);
  const [transactions, setTransactions] = useState([]);

  // Program config form
  const [programForm, setProgramForm] = useState({
    enabled: true,
    pointsPerUnit: "1",
    spendUnitMajor: "100",
    pointValueMajor: "1",
    minRedeemPoints: "50",
    returnWindowDays: "14",
    allowSelfServiceReturns: true,
  });

  // Wallet adjustment form
  const [adjustForm, setAdjustForm] = useState({
    customerId: "",
    mode: "credit_issued", // credit_issued | credit_redeemed | points_earned | points_redeemed
    amount: "",
    reason: "",
  });

  // Convert points form
  const [convertForm, setConvertForm] = useState({
    customerId: "",
    pointsToRedeem: "50",
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/loyalty/wallets", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to load loyalty wallets."));
      setSummary(data.summary || {});
      setWallets(data.wallets || []);
      setTransactions(data.transactions || []);
      if (data.program) {
        setProgramForm({
          enabled: Boolean(data.program.enabled),
          pointsPerUnit: String(data.program.pointsPerUnit ?? 1),
          spendUnitMajor: String(Number(data.program.spendUnitMinor || 10000) / 100),
          pointValueMajor: String(Number(data.program.pointValueMinor || 100) / 100),
          minRedeemPoints: String(data.program.minRedeemPoints ?? 50),
          returnWindowDays: String(data.program.returnWindowDays ?? 14),
          allowSelfServiceReturns: data.program.allowSelfServiceReturns !== false,
        });
      }
      if ((data.wallets || []).length > 0) {
        setAdjustForm((p) => (p.customerId ? p : { ...p, customerId: data.wallets[0].id }));
        setConvertForm((p) => (p.customerId ? p : { ...p, customerId: data.wallets[0].id }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSaveProgram(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/loyalty/program", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: programForm.enabled,
          pointsPerUnit: Math.max(0, Number(programForm.pointsPerUnit || 0)),
          spendUnitMinor: Math.max(100, Math.round(Number(programForm.spendUnitMajor || 100) * 100)),
          pointValueMinor: Math.max(1, Math.round(Number(programForm.pointValueMajor || 1) * 100)),
          minRedeemPoints: Math.max(1, Number(programForm.minRedeemPoints || 50)),
          returnWindowDays: Math.max(1, Number(programForm.returnWindowDays || 14)),
          allowSelfServiceReturns: programForm.allowSelfServiceReturns,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to update loyalty program."));
      setNotice("Loyalty points rules and self-service RMA window saved.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjustWallet(e) {
    e.preventDefault();
    if (!adjustForm.customerId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const rawVal = Math.abs(Number(adjustForm.amount || 0));
      if (!rawVal) throw new Error("Enter a positive amount or point value.");

      let amountMinor = 0;
      let pointsDelta = 0;
      if (adjustForm.mode === "credit_issued") amountMinor = Math.round(rawVal * 100);
      if (adjustForm.mode === "credit_redeemed") amountMinor = -Math.round(rawVal * 100);
      if (adjustForm.mode === "points_earned") pointsDelta = Math.round(rawVal);
      if (adjustForm.mode === "points_redeemed") pointsDelta = -Math.round(rawVal);

      const res = await apiFetch("/api/v1/loyalty/adjust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: adjustForm.customerId,
          kind: adjustForm.mode,
          amountMinor,
          pointsDelta,
          reason: adjustForm.reason.trim() || "Manual CRM wallet adjustment",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Wallet adjustment failed."));
      setAdjustForm((p) => ({ ...p, amount: "", reason: "" }));
      setNotice(`Updated wallet for ${data.customerName}.`);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConvertPoints(e) {
    e.preventDefault();
    if (!convertForm.customerId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/loyalty/convert-points", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: convertForm.customerId,
          pointsToRedeem: Math.max(1, Number(convertForm.pointsToRedeem || 0)),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Points conversion failed."));
      setNotice(
        `Converted ${convertForm.pointsToRedeem} points into ${money(
          data.creditIssuedMinor,
          summary.currencyCode,
        )} Store Credit!`,
      );
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const cur = summary.currencyCode || "USD";

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div
          style={{
            background: "#eef2ff",
            border: "1px solid #ccd7ff",
            color: "#1c39a3",
            padding: "10px 14px",
            borderRadius: "8px",
            fontSize: "13px",
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      {/* KPI Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "12px" }}>
        {[
          {
            label: "Store Credit Outstanding",
            value: money(summary.totalCreditOutstandingMinor, cur),
            sub: "Spendable customer wallet liability",
            icon: Wallet,
          },
          {
            label: "Loyalty Points Circulating",
            value: Number(summary.totalPointsOutstanding || 0).toLocaleString(),
            sub: `Min redeem: ${programForm.minRedeemPoints} pts`,
            icon: Award,
          },
          {
            label: "Active Wallets",
            value: summary.activeWalletsCount || 0,
            sub: `Across ${wallets.length} customers`,
            icon: Coins,
          },
          {
            label: "Self-Service Return Window",
            value: `${programForm.returnWindowDays} Days`,
            sub: programForm.allowSelfServiceReturns ? "Portal active at /returns" : "Portal paused",
            icon: CheckCircle2,
          },
        ].map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="adminCard" style={{ padding: "14px 16px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "12px", color: "#5a6376", fontWeight: 600 }}>{k.label}</span>
                <Icon size={15} color="#2447c5" />
              </div>
              <div style={{ fontSize: "21px", fontWeight: 800, color: "#11141c", marginTop: "4px" }}>{k.value}</div>
              <div style={{ fontSize: "11.5px", color: "#5a6376", marginTop: "2px" }}>{k.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Controls Grid: Issue/Redeem + Convert + Program Rules */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "16px" }}>
        {/* Issue / Redeem Store Credit & Points */}
        <form
          onSubmit={handleAdjustWallet}
          className="adminCard"
          style={{ padding: "18px", display: "grid", gap: "12px", alignContent: "start" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Plus size={16} color="#2447c5" />
            <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Issue / Redeem Store Credit &amp; Points</h3>
          </div>
          <label className="shopifyFieldLabel">
            Customer *
            <select
              className="shopifyInput"
              required
              value={adjustForm.customerId}
              onChange={(e) => setAdjustForm((p) => ({ ...p, customerId: e.target.value }))}
            >
              {wallets.length === 0 && <option value="">No customers yet</option>}
              {wallets.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.fullName} — Credit: {money(w.storeCreditBalanceMinor, w.currencyCode)} · {w.loyaltyPointsBalance} pts
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: "10px" }}>
            <label className="shopifyFieldLabel">
              Action Type
              <select
                className="shopifyInput"
                value={adjustForm.mode}
                onChange={(e) => setAdjustForm((p) => ({ ...p, mode: e.target.value }))}
              >
                <option value="credit_issued">Issue Store Credit (+)</option>
                <option value="credit_redeemed">Redeem Store Credit (-)</option>
                <option value="points_earned">Award Loyalty Points (+)</option>
                <option value="points_redeemed">Deduct Loyalty Points (-)</option>
              </select>
            </label>
            <label className="shopifyFieldLabel">
              {adjustForm.mode.startsWith("points") ? "Points *" : `Amount (${cur}) *`}
              <input
                className="shopifyInput"
                type="number"
                step="any"
                min="0.01"
                required
                placeholder={adjustForm.mode.startsWith("points") ? "e.g. 100" : "e.g. 500"}
                value={adjustForm.amount}
                onChange={(e) => setAdjustForm((p) => ({ ...p, amount: e.target.value }))}
              />
            </label>
          </div>
          <label className="shopifyFieldLabel">
            Reason / Note *
            <input
              className="shopifyInput"
              required
              placeholder="e.g. VIP appreciation bonus or RMA store credit"
              value={adjustForm.reason}
              onChange={(e) => setAdjustForm((p) => ({ ...p, reason: e.target.value }))}
            />
          </label>
          <button type="submit" className="shopifyBtnPrimary" disabled={busy || wallets.length === 0} style={{ justifySelf: "start" }}>
            Apply Wallet Adjustment
          </button>

          {/* Points -> Store Credit Converter */}
          <div style={{ borderTop: "1px solid #e5e8f0", paddingTop: "12px", marginTop: "4px", display: "grid", gap: "10px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13.5px", fontWeight: 700, color: "#11141c" }}>
              <ArrowRightLeft size={14} color="#2447c5" /> Convert Points to Store Credit
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr auto", gap: "8px", alignItems: "end" }}>
              <select
                className="shopifyInput"
                value={convertForm.customerId}
                onChange={(e) => setConvertForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.fullName} ({w.loyaltyPointsBalance} pts)
                  </option>
                ))}
              </select>
              <input
                className="shopifyInput"
                type="number"
                min="1"
                value={convertForm.pointsToRedeem}
                onChange={(e) => setConvertForm((p) => ({ ...p, pointsToRedeem: e.target.value }))}
              />
              <button
                type="button"
                className="shopifyRowBtn primary"
                disabled={busy || wallets.length === 0}
                onClick={handleConvertPoints}
              >
                Convert
              </button>
            </div>
          </div>
        </form>

        {/* Loyalty Program & Self-Service Return Policy Settings */}
        <form
          onSubmit={handleSaveProgram}
          className="adminCard"
          style={{ padding: "18px", display: "grid", gap: "12px", alignContent: "start" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Sliders size={16} color="#2447c5" />
            <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Loyalty &amp; Self-Service Return Rules</h3>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <label className="shopifyFieldLabel">
              Points Earned
              <input
                className="shopifyInput"
                type="number"
                min="0"
                value={programForm.pointsPerUnit}
                onChange={(e) => setProgramForm((p) => ({ ...p, pointsPerUnit: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              Per Spend Amount ({cur})
              <input
                className="shopifyInput"
                type="number"
                min="1"
                value={programForm.spendUnitMajor}
                onChange={(e) => setProgramForm((p) => ({ ...p, spendUnitMajor: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              1 Point Value ({cur})
              <input
                className="shopifyInput"
                type="number"
                step="0.01"
                min="0.01"
                value={programForm.pointValueMajor}
                onChange={(e) => setProgramForm((p) => ({ ...p, pointValueMajor: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              Min Points to Redeem
              <input
                className="shopifyInput"
                type="number"
                min="1"
                value={programForm.minRedeemPoints}
                onChange={(e) => setProgramForm((p) => ({ ...p, minRedeemPoints: e.target.value }))}
              />
            </label>
          </div>
          <label className="shopifyFieldLabel">
            Self-Service Return Window (Days from delivery/order)
            <input
              className="shopifyInput"
              type="number"
              min="1"
              max="365"
              value={programForm.returnWindowDays}
              onChange={(e) => setProgramForm((p) => ({ ...p, returnWindowDays: e.target.value }))}
            />
          </label>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={programForm.enabled}
                onChange={(e) => setProgramForm((p) => ({ ...p, enabled: e.target.checked }))}
              />
              Loyalty Program Active
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                checked={programForm.allowSelfServiceReturns}
                onChange={(e) => setProgramForm((p) => ({ ...p, allowSelfServiceReturns: e.target.checked }))}
              />
              Enable Public `/returns` Portal
            </label>
          </div>
          <button type="submit" className="shopifyBtnPrimary" disabled={busy} style={{ justifySelf: "start" }}>
            Save Loyalty &amp; RMA Rules
          </button>
        </form>
      </div>

      {/* Store Credit & Loyalty Ledger Table */}
      <section className="adminCard" style={{ padding: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
          <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>
            Store Credit &amp; Points Ledger ({transactions.length})
          </h3>
          <button type="button" className="shopifyRowBtn" onClick={loadData} disabled={loading}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Date</th>
                <th>Customer</th>
                <th>Event</th>
                <th>Credit Delta</th>
                <th>Points Delta</th>
                <th>Balance After</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: "24px", color: "#5a6376" }}>
                    {loading ? "Loading ledger..." : "No store credit or loyalty transactions recorded yet."}
                  </td>
                </tr>
              ) : (
                transactions.map((t) => (
                  <tr key={t.id}>
                    <td style={{ fontSize: "12px", whiteSpace: "nowrap" }}>
                      {new Date(t.createdAt).toLocaleString()}
                    </td>
                    <td>
                      <b>{t.customerName}</b>
                      {t.customerPhone && (
                        <div style={{ fontSize: "11.5px", color: "#5a6376" }}>{t.customerPhone}</div>
                      )}
                    </td>
                    <td>
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: "6px",
                          background: "#eef2ff",
                          color: "#1c39a3",
                          fontSize: "11.5px",
                          fontWeight: 700,
                        }}
                      >
                        {t.kind.replace(/_/g, " ")}
                      </span>
                    </td>
                    <td style={{ fontWeight: 700, color: t.amountMinor >= 0 ? "#2447c5" : "#b91c1c" }}>
                      {t.amountMinor !== 0
                        ? `${t.amountMinor > 0 ? "+" : ""}${money(t.amountMinor, t.currencyCode)}`
                        : "—"}
                    </td>
                    <td style={{ fontWeight: 700, color: t.pointsDelta >= 0 ? "#2447c5" : "#b91c1c" }}>
                      {t.pointsDelta !== 0 ? `${t.pointsDelta > 0 ? "+" : ""}${t.pointsDelta} pts` : "—"}
                    </td>
                    <td style={{ fontSize: "12.5px" }}>
                      <b>{money(t.balanceAfterMinor, t.currencyCode)}</b> · {t.pointsAfter} pts
                    </td>
                    <td style={{ fontSize: "12.5px", color: "#5a6376" }}>{t.reason}</td>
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
