"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";

export default function BackendHealthPanel() {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadHealth() {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/v1/system-health", { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(result, "Unable to run backend health check."));
      setHealth(result);
    } catch (healthError) {
      setError(healthError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadHealth();
  }, []);

  const summary = health?.summary || { passed: 0, warnings: 0, failed: 0, total: 0 };
  const checks = Array.isArray(health?.checks) ? health.checks : [];
  const securitySummary = health?.securitySummary || { passed: 0, total: 0 };
  const securityAudit = Array.isArray(health?.securityAudit) ? health.securityAudit : [];
  const okCount = Number(summary.passed ?? summary.ok ?? 0);
  const warnCount = Number(summary.warnings ?? summary.warning ?? 0);
  const failCount = Number(summary.failed ?? summary.fail ?? 0);
  const totalCount = Math.max(1, Number(summary.total || okCount + warnCount + failCount));
  const secTotal = Math.max(1, Number(securitySummary.total || securityAudit.length));
  const statusClass = (status) => (status === "ok" ? "activeStatus" : status === "warning" ? "processing" : "cancelled");

  return (
    <div className="settingsStack">
      <section className="adminCard settingsForm settingsWideForm">
        <div className="inventoryListHead">
          <div>
            <h2>System Infrastructure &amp; Database Health</h2>
            <span>{health?.architecture || "Live health checks across PostgreSQL (RLS), Redis/Valkey, Object Storage, and Background Queues."}</span>
          </div>
          <button type="button" onClick={loadHealth} disabled={loading} aria-busy={loading}>
            <RefreshCw /> {loading ? "Checking..." : "Refresh"}
          </button>
        </div>
        {error && <div className="adminErrorBanner">{error}</div>}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: "12px",
            marginBottom: "16px",
          }}
        >
          <article style={{ padding: "14px 16px", borderRadius: "10px", background: "#f0fdf4", border: "1px solid #bbf7d0", display: "grid", gap: "4px" }}>
            <span style={{ fontSize: "12px", fontWeight: 600, color: "#166534" }}>Healthy</span>
            <b style={{ fontSize: "24px", color: "#14532d" }}>{okCount}</b>
            <small style={{ fontSize: "12px", color: "#15803d" }}>Passing services</small>
          </article>
          <article style={{ padding: "14px 16px", borderRadius: "10px", background: "#fffbeb", border: "1px solid #fde68a", display: "grid", gap: "4px" }}>
            <span style={{ fontSize: "12px", fontWeight: 600, color: "#92400e" }}>Degraded / Optional</span>
            <b style={{ fontSize: "24px", color: "#78350f" }}>{warnCount}</b>
            <small style={{ fontSize: "12px", color: "#b45309" }}>Warnings / fallbacks</small>
          </article>
          <article style={{ padding: "14px 16px", borderRadius: "10px", background: failCount > 0 ? "#fef2f2" : "#f8faf9", border: `1px solid ${failCount > 0 ? "#fecaca" : "#e2e8e4"}`, display: "grid", gap: "4px" }}>
            <span style={{ fontSize: "12px", fontWeight: 600, color: failCount > 0 ? "#991b1b" : "#475569" }}>Errors</span>
            <b style={{ fontSize: "24px", color: failCount > 0 ? "#7f1d1d" : "#0f172a" }}>{failCount}</b>
            <small style={{ fontSize: "12px", color: failCount > 0 ? "#b91c1c" : "#64748b" }}>Action needed</small>
          </article>
        </div>
        <div className="visualProgressGrid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "16px", marginBottom: "16px" }}>
          <div style={{ padding: "12px 14px", borderRadius: "10px", background: "#f8faf9", border: "1px solid #e2e8e4" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", fontWeight: 700, marginBottom: "6px" }}>
              <span>Infrastructure health</span>
              <span>{Math.round((okCount / totalCount) * 100)}%</span>
            </div>
            <div style={{ height: "8px", borderRadius: "999px", background: "#e2e8e4", overflow: "hidden" }}>
              <div style={{ width: `${Math.round((okCount / totalCount) * 100)}%`, height: "100%", background: "#2447c5" }} />
            </div>
            <small style={{ color: "#64748b", fontSize: "12px" }}>{okCount} passing · {warnCount} warnings · {failCount} errors</small>
          </div>
          <div style={{ padding: "12px 14px", borderRadius: "10px", background: "#f8faf9", border: "1px solid #e2e8e4" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", fontWeight: 700, marginBottom: "6px" }}>
              <span>Security controls</span>
              <span>{Math.round((Number(securitySummary.passed || 0) / secTotal) * 100)}%</span>
            </div>
            <div style={{ height: "8px", borderRadius: "999px", background: "#e2e8e4", overflow: "hidden" }}>
              <div style={{ width: `${Math.round((Number(securitySummary.passed || 0) / secTotal) * 100)}%`, height: "100%", background: "#2447c5" }} />
            </div>
            <small style={{ color: "#64748b", fontSize: "12px" }}>{securitySummary.passed || 0} of {secTotal} security controls enforced</small>
          </div>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr><th>Service</th><th>Status</th><th>Latency</th><th>Detail</th></tr>
            </thead>
            <tbody>
              {checks.map((check) => (
                <tr key={check.id || check.name}>
                  <td><b>{check.name}</b></td>
                  <td><span className={`statusBadge ${statusClass(check.status)}`}>{check.status}</span></td>
                  <td>{check.latencyMs ? `${check.latencyMs}ms` : "—"}</td>
                  <td>{check.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!checks.length && <div className="inventoryEmpty">{loading ? "Running infrastructure checks..." : "No health checks available."}</div>}
        </div>
      </section>

      <section className="adminCard settingsForm settingsWideForm">
        <div className="inventoryListHead">
          <div>
            <h2>Authentication &amp; Multi-Tenant Security Controls</h2>
            <span>PostgreSQL RLS isolation, credential encryption, revocable sessions, and CSRF protection.</span>
          </div>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr><th>Security Control</th><th>Status</th><th>Detail</th></tr>
            </thead>
            <tbody>
              {securityAudit.map((item) => (
                <tr key={item.id || item.name}>
                  <td><b>{item.name}</b></td>
                  <td><span className={`statusBadge ${statusClass(item.status)}`}>{item.status}</span></td>
                  <td>{item.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!securityAudit.length && <div className="inventoryEmpty">{loading ? "Checking security posture..." : "No security audit data available."}</div>}
        </div>
      </section>
    </div>
  );
}
