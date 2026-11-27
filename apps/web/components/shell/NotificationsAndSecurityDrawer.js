"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { useTenant } from "../../lib/tenantContext";

export default function NotificationsAndSecurityDrawer() {
  const tenant = useTenant();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("notifications"); // "notifications" | "onboarding" | "security"
  const [unreadCount, setUnreadCount] = useState(0);
  const [liveAlerts, setLiveAlerts] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [onboarding, setOnboarding] = useState(null);
  const [security, setSecurity] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [liveToast, setLiveToast] = useState(null);
  const toastTimerRef = useRef(null);

  // Custom team notification composer
  const [noteTitle, setNoteTitle] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [noteCategory, setNoteCategory] = useState("order");

  // 2FA setup & disable state
  const [totpSetup, setTotpSetup] = useState(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [disable2faForm, setDisable2faForm] = useState({ password: "", code: "" });

  // Password change state
  const [pwdForm, setPwdForm] = useState({ currentPassword: "", newPassword: "" });

  const loadData = useCallback(async () => {
    try {
      const [notifRes, secRes] = await Promise.all([
        apiFetch("/api/v1/notifications", { cache: "no-store" }),
        apiFetch("/api/v1/security/onboarding", { cache: "no-store" }),
      ]);
      if (notifRes.ok) {
        const nd = await notifRes.json();
        setUnreadCount(nd.unreadCount || 0);
        setLiveAlerts(nd.liveAlerts || []);
        setNotifications(nd.notifications || []);
      }
      if (secRes.ok) {
        const sd = await secRes.json();
        setOnboarding(sd.onboarding || null);
        setSecurity(sd.security || null);
      }
    } catch {
      // Non-fatal background fetch
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const subscribeRealtime = tenant?.subscribeRealtime;
  useEffect(() => {
    if (!subscribeRealtime) return undefined;
    const unsubscribe = subscribeRealtime((evt) => {
      if (evt?.type === "notification.created") {
        loadData();
        const note = evt?.payload?.notification;
        if (note?.title) {
          setLiveToast({
            title: note.title,
            body: note.body || "",
            severity: note.severity || "info",
          });
          if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
          toastTimerRef.current = setTimeout(() => {
            setLiveToast(null);
          }, 6000);
        }
      }
    });
    return () => {
      unsubscribe?.();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [subscribeRealtime, loadData]);

  async function handleMarkAllRead() {
    setBusy(true);
    try {
      await apiFetch("/api/v1/notifications/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      await loadData();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateNotification(e) {
    e.preventDefault();
    if (!noteTitle.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: noteCategory,
          severity: "info",
          title: noteTitle.trim(),
          body: noteBody.trim(),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(extractApiError(d, "Unable to broadcast notification."));
      }
      setNoteTitle("");
      setNoteBody("");
      setNotice("Team alert broadcasted via live SSE.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStart2faSetup() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/security/2fa/setup", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to initialize 2FA."));
      setTotpSetup(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleEnable2fa(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/security/2fa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: totpCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Invalid authenticator code."));
      setTotpSetup(null);
      setTotpCode("");
      if (Array.isArray(data.recoveryCodes)) {
        setRecoveryCodes(data.recoveryCodes);
      }
      setNotice("Two-Factor Authentication (2FA) is now enabled. Save your one-time recovery codes below.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable2fa(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/security/2fa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: disable2faForm.password,
          code: disable2faForm.code.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to disable 2FA."));
      setDisable2faForm({ password: "", code: "" });
      setRecoveryCodes([]);
      setNotice("Two-Factor Authentication disabled.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/security/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pwdForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Password update failed."));
      setPwdForm({ currentPassword: "", newPassword: "" });
      setNotice("Account password updated.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* Topbar Trigger Buttons */}
      <button
        type="button"
        className="wsTopbarBtn wsHideBelow1220"
        onClick={() => {
          setActiveTab("onboarding");
          setOpen(true);
          loadData();
        }}
        title="Workspace setup checklist & account security"
      >
        <ShieldCheck size={13} color="#2447c5" />
        <span>Setup {onboarding ? `${onboarding.completionPct}%` : ""}</span>
      </button>

      <button
        type="button"
        className="wsTopbarBtn"
        aria-label="Open Notifications Center"
        onClick={() => {
          setActiveTab("notifications");
          setOpen(true);
          loadData();
        }}
        title="Operational alerts & notifications"
      >
        <Bell size={13} color="#2d3444" />
        <span>Alerts</span>
        {unreadCount > 0 && (
          <span
            style={{
              background: "#dc2626",
              color: "#ffffff",
              borderRadius: "999px",
              padding: "1px 6px",
              fontSize: "10.5px",
              fontWeight: 700,
              lineHeight: 1.4,
            }}
          >
            {unreadCount}
          </span>
        )}
      </button>

      {/* Live SSE Notification Toast */}
      {liveToast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            bottom: "20px",
            right: "20px",
            zIndex: 1200,
            maxWidth: "360px",
            background: "#0f172a",
            color: "#f8fafc",
            border: "1px solid rgba(255,255,255,0.16)",
            borderRadius: "10px",
            padding: "12px 14px",
            boxShadow: "0 12px 32px rgba(15,23,42,0.32)",
            display: "flex",
            alignItems: "flex-start",
            gap: "10px",
          }}
        >
          <Bell size={16} style={{ marginTop: "2px", flexShrink: 0, color: "#38bdf8" }} />
          <div
            style={{ flex: 1, minWidth: 0, cursor: "pointer" }}
            onClick={() => {
              setActiveTab("notifications");
              setOpen(true);
              setLiveToast(null);
            }}
          >
            <div style={{ fontSize: "13px", fontWeight: 700, lineHeight: 1.3 }}>{liveToast.title}</div>
            {liveToast.body && (
              <div style={{ fontSize: "12px", color: "#cbd5e1", marginTop: "3px", lineHeight: 1.35 }}>
                {liveToast.body}
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Dismiss notification toast"
            onClick={() => setLiveToast(null)}
            style={{
              background: "transparent",
              border: "none",
              color: "#94a3b8",
              cursor: "pointer",
              padding: "2px",
              display: "inline-flex",
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Slide-Over Drawer */}
      {open && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(17, 20, 28, 0.48)",
            backdropFilter: "blur(3px)",
            zIndex: 10400,
            display: "flex",
            justifyContent: "flex-end",
          }}
        >
          <div
            style={{
              width: "min(520px, 100vw)",
              height: "100%",
              background: "#ffffff",
              color: "#11141c",
              overflowY: "auto",
              padding: "22px",
              display: "grid",
              alignContent: "start",
              gap: "16px",
              boxShadow: "-10px 0 36px rgba(17, 20, 28, 0.2)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "18px" }}>Notifications, Onboarding &amp; Security</h2>
                <small style={{ color: "#64748b" }}>Live operational alerts, setup checklist &amp; 2FA protection</small>
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <button type="button" className="shopifyRowBtn" onClick={loadData}><RefreshCw size={13} /></button>
                <button type="button" className="shopifyRowBtn" onClick={() => setOpen(false)}><X size={15} /></button>
              </div>
            </div>

            {error && <div className="adminErrorBanner">{error}</div>}
            {notice && (
              <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "9px 12px", borderRadius: "8px", fontSize: "12.5px", fontWeight: 600 }}>
                {notice}
              </div>
            )}

            {/* Drawer Tabs */}
            <div style={{ display: "flex", gap: "6px", borderBottom: "1px solid #e2e8f0", paddingBottom: "8px" }}>
              {[
                { id: "notifications", label: `Alerts (${unreadCount})`, icon: Bell },
                { id: "onboarding", label: `Onboarding (${onboarding?.completionPct || 0}%)`, icon: Sparkles },
                { id: "security", label: "2FA & Password", icon: Lock },
              ].map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "5px",
                      padding: "6px 12px",
                      borderRadius: "7px",
                      fontSize: "12.5px",
                      fontWeight: active ? 700 : 600,
                      border: active ? "1px solid #2447c5" : "1px solid #e5e8f0",
                      background: active ? "#eef2ff" : "#ffffff",
                      color: active ? "#2447c5" : "#5a6376",
                      cursor: "pointer",
                    }}
                  >
                    <Icon size={13} /> {t.label}
                  </button>
                );
              })}
            </div>

            {/* TAB 1: NOTIFICATIONS */}
            {activeTab === "notifications" && (
              <div style={{ display: "grid", gap: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <b style={{ fontSize: "13.5px" }}>Live Operational Alerts</b>
                  {notifications.some((n) => !n.isRead) && (
                    <button type="button" className="shopifyRowBtn" disabled={busy} onClick={handleMarkAllRead}>
                      Mark All Read
                    </button>
                  )}
                </div>

                {liveAlerts.map((al) => (
                  <a
                    key={al.id}
                    href={al.actionUrl}
                    onClick={() => setOpen(false)}
                    style={{
                      textDecoration: "none",
                      color: "inherit",
                      padding: "12px",
                      borderRadius: "8px",
                      border: al.severity === "critical" ? "1px solid #fecaca" : "1px solid #fde68a",
                      background: al.severity === "critical" ? "#fef2f2" : "#fffbeb",
                      display: "grid",
                      gap: "4px",
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: "13px", color: al.severity === "critical" ? "#991b1b" : "#92400e", display: "flex", alignItems: "center", gap: "6px" }}>
                      <AlertTriangle size={14} /> {al.title}
                    </div>
                    <div style={{ fontSize: "12px", color: "#475569" }}>{al.body}</div>
                  </a>
                ))}

                {notifications.length === 0 && liveAlerts.length === 0 && (
                  <div style={{ padding: "24px", textAlign: "center", color: "#64748b", background: "#f8fafc", borderRadius: "8px", fontSize: "13px" }}>
                    All caught up! Zero unread alerts.
                  </div>
                )}

                {notifications.map((n) => (
                  <div
                    key={n.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                      background: n.isRead ? "#fff" : "#eef2ff",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#64748b" }}>
                      <span style={{ textTransform: "uppercase", fontWeight: 700 }}>{n.category}</span>
                      <span>{new Date(n.createdAt).toLocaleString()}</span>
                    </div>
                    <div style={{ fontWeight: 700, fontSize: "13px", marginTop: "2px" }}>{n.title}</div>
                    {n.body && <div style={{ fontSize: "12px", color: "#475569", marginTop: "2px" }}>{n.body}</div>}
                  </div>
                ))}

                <form onSubmit={handleCreateNotification} style={{ borderTop: "1px solid #e2e8f0", paddingTop: "12px", display: "grid", gap: "8px" }}>
                  <div style={{ fontSize: "12.5px", fontWeight: 700 }}>Broadcast Team Notification</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: "6px" }}>
                    <select className="shopifyInput" value={noteCategory} onChange={(e) => setNoteCategory(e.target.value)}>
                      <option value="order">Orders</option>
                      <option value="cod">COD Queue</option>
                      <option value="inventory">Inventory</option>
                      <option value="shipping">Shipping</option>
                      <option value="finance">Finance</option>
                    </select>
                    <input className="shopifyInput" required placeholder="Alert headline..." value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} />
                  </div>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input className="shopifyInput" placeholder="Optional details..." value={noteBody} onChange={(e) => setNoteBody(e.target.value)} />
                    <button type="submit" className="shopifyBtnPrimary" disabled={busy}><Plus size={13} /> Post</button>
                  </div>
                </form>
              </div>
            )}

            {/* TAB 2: ONBOARDING CHECKLIST */}
            {activeTab === "onboarding" && !onboarding && (
              <div style={{ padding: "24px", textAlign: "center", color: "#5a6376", background: "#f4f6fb", borderRadius: "10px", fontSize: "13px" }}>
                Loading workspace setup progress...
              </div>
            )}
            {activeTab === "onboarding" && onboarding && (
              <div style={{ display: "grid", gap: "12px" }}>
                <div style={{ padding: "14px", background: "#f4f6fb", borderRadius: "10px", border: "1px solid #e5e8f0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: "13.5px" }}>
                    <span>Workspace Setup Progress</span>
                    <span>{onboarding.completedSteps} / {onboarding.totalSteps} ({onboarding.completionPct}%)</span>
                  </div>
                  <div style={{ height: "8px", background: "#e5e8f0", borderRadius: "999px", marginTop: "8px", overflow: "hidden" }}>
                    <div style={{ width: `${onboarding.completionPct}%`, height: "100%", background: "#2447c5", transition: "width 0.25s ease" }} />
                  </div>
                </div>

                {(onboarding.checklist || []).map((step) => (
                  <a
                    key={step.id}
                    href={step.actionUrl}
                    onClick={() => setOpen(false)}
                    style={{
                      textDecoration: "none",
                      color: "inherit",
                      padding: "12px",
                      borderRadius: "8px",
                      border: step.completed ? "1px solid #ccd7ff" : "1px solid #e5e8f0",
                      background: step.completed ? "#f3f6ff" : "#ffffff",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, fontSize: "13px" }}>
                      <CheckCircle2 size={16} color={step.completed ? "#2447c5" : "#94a3b8"} />
                      {step.title}
                    </div>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: step.completed ? "#2447c5" : "#5a6376" }}>
                      {step.completed ? "Done" : "Open ->"}
                    </span>
                  </a>
                ))}
              </div>
            )}

            {/* TAB 3: ACCOUNT SECURITY & 2FA */}
            {activeTab === "security" && (
              <div style={{ display: "grid", gap: "16px" }}>
                <div style={{ padding: "14px", borderRadius: "10px", border: "1px solid #e2e8f0", display: "grid", gap: "10px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <b style={{ fontSize: "14px", display: "flex", alignItems: "center", gap: "6px" }}>
                        <KeyRound size={15} /> Two-Factor Authentication (TOTP)
                      </b>
                      <small style={{ color: "#64748b" }}>Protect admin login with Google Authenticator or Authy</small>
                    </div>
                    <span className={`statusBadge ${security?.twoFactorEnabled ? "activeStatus" : "pending"}`}>
                      {security?.twoFactorEnabled ? "Enabled" : "Disabled"}
                    </span>
                  </div>

                  {recoveryCodes.length > 0 && (
                    <div style={{ padding: "10px", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: "8px", fontSize: "12px" }}>
                      <b>One-Time Recovery Codes (shown once — save securely):</b>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px", marginTop: "6px", fontFamily: "monospace", fontWeight: 700 }}>
                        {recoveryCodes.map((rc) => (
                          <span key={rc} style={{ padding: "4px 6px", background: "#fff", border: "1px solid #e2e8f0", borderRadius: "4px" }}>{rc}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {security?.twoFactorEnabled ? (
                    <form onSubmit={handleDisable2fa} style={{ display: "grid", gap: "8px", background: "#fef2f2", padding: "10px", borderRadius: "8px", border: "1px solid #fecaca" }}>
                      <div style={{ fontSize: "12px", fontWeight: 600, color: "#991b1b" }}>
                        Re-authenticate to disable 2FA ({security.recoveryCodesRemaining ?? 0} recovery codes remaining)
                      </div>
                      <input
                        className="shopifyInput"
                        type="password"
                        required
                        placeholder="Current password"
                        value={disable2faForm.password}
                        onChange={(e) => setDisable2faForm((f) => ({ ...f, password: e.target.value }))}
                      />
                      <input
                        className="shopifyInput"
                        type="text"
                        required
                        placeholder="6-digit authenticator or recovery code"
                        value={disable2faForm.code}
                        onChange={(e) => setDisable2faForm((f) => ({ ...f, code: e.target.value }))}
                      />
                      <button type="submit" className="shopifyRowBtn danger" disabled={busy}>
                        Disable 2FA
                      </button>
                    </form>
                  ) : !totpSetup ? (
                    <button type="button" className="shopifyBtnPrimary" disabled={busy} onClick={handleStart2faSetup}>
                      Generate 2FA Authenticator Key
                    </button>
                  ) : (
                    <form onSubmit={handleEnable2fa} style={{ display: "grid", gap: "8px", background: "#f8fafc", padding: "12px", borderRadius: "8px" }}>
                      <div style={{ fontSize: "12px", color: "#334155" }}>
                        Enter this Base32 secret in your Authenticator app:
                        <div style={{ fontFamily: "monospace", fontWeight: 800, fontSize: "14px", padding: "6px", background: "#fff", border: "1px solid #cbd5e1", borderRadius: "4px", marginTop: "4px", letterSpacing: "1px" }}>
                          {totpSetup.secret}
                        </div>
                      </div>
                      <label className="shopifyFieldLabel">6-Digit Verification Code
                        <input className="shopifyInput" required maxLength={6} placeholder="123456" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} />
                      </label>
                      <button type="submit" className="shopifyBtnPrimary" disabled={busy}>Verify &amp; Activate 2FA</button>
                    </form>
                  )}
                </div>

                <form onSubmit={handleChangePassword} style={{ padding: "14px", borderRadius: "10px", border: "1px solid #e2e8f0", display: "grid", gap: "10px" }}>
                  <b style={{ fontSize: "14px" }}>Change Account Password</b>
                  <label className="shopifyFieldLabel">Current Password
                    <input className="shopifyInput" type="password" required value={pwdForm.currentPassword} onChange={(e) => setPwdForm((p) => ({ ...p, currentPassword: e.target.value }))} />
                  </label>
                  <label className="shopifyFieldLabel">New Password (min 10 chars)
                    <input className="shopifyInput" type="password" required minLength={10} value={pwdForm.newPassword} onChange={(e) => setPwdForm((p) => ({ ...p, newPassword: e.target.value }))} />
                  </label>
                  <button type="submit" className="shopifyBtnPrimary" disabled={busy}>Update Password</button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
