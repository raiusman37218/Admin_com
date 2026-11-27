"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiFetch, extractApiError } from "../../../lib/apiClient";
import { useTenant } from "../../../lib/tenantContext";

export default function AcceptInvitePage() {
  const params = useParams();
  const router = useRouter();
  const tenant = useTenant();
  const token = String(params?.token || "");

  const [invite, setInvite] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!token) return;
    apiFetch(`/api/v1/auth/invitations/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(extractApiError(data, "Invitation is invalid."));
        setInvite(data.invitation);
        setName(data.invitation.name || "");
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [token]);

  async function handleAccept(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          name,
          password: password || undefined,
          totpCode: totpCode.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to accept invitation."));
      await tenant?.refreshContext?.();
      router.push("/workspace");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px", fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      <div style={{ width: "min(440px, 100%)", background: "#ffffff", borderRadius: "14px", padding: "30px", border: "1px solid #e5e8f0", boxShadow: "0 12px 32px rgba(17, 20, 28, 0.06)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "18px" }}>
          <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 30, height: 30, borderRadius: 8 }} />
          <b style={{ fontSize: "17px", color: "#11141c", letterSpacing: "-0.02em" }}>CommerceOS Team Invitation</b>
        </div>

        {loading && <p style={{ color: "#64748b" }}>Verifying invitation...</p>}
        {error && <div className="adminErrorBanner" style={{ marginBottom: "14px" }}>{error}</div>}

        {invite && invite.status !== "pending" && (
          <div>
            <p style={{ color: "#991b1b", fontWeight: 600 }}>
              This invitation is currently <b>{invite.status}</b>. Contact your workspace owner for a fresh link.
            </p>
          </div>
        )}

        {invite && invite.status === "pending" && (
          <form onSubmit={handleAccept} style={{ display: "grid", gap: "14px" }}>
            <p style={{ margin: 0, fontSize: "13.5px", color: "#334155" }}>
              You have been invited to join <b>{invite.workspaceName}</b> as <b>{invite.roleName}</b> ({invite.email}).
            </p>
            {invite.requiresPassword && (
              <>
                <label className="shopifyFieldLabel">
                  Your Full Name
                  <input className="shopifyInput" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Full Name" />
                </label>
                <label className="shopifyFieldLabel">
                  Create Password (min 10 characters)
                  <input type="password" minLength={10} required className="shopifyInput" value={password} onChange={(e) => setPassword(e.target.value)} />
                </label>
              </>
            )}
            {invite.requiresExistingAuth && (
              <>
                <p style={{ margin: 0, fontSize: "12.5px", color: "#475569" }}>
                  Verify your existing CommerceOS account password to join this workspace.
                </p>
                <label className="shopifyFieldLabel">
                  Current Password
                  <input type="password" required className="shopifyInput" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your existing password" />
                </label>
                {invite.requires2fa && (
                  <label className="shopifyFieldLabel">
                    2FA Authenticator or Recovery Code
                    <input type="text" required className="shopifyInput" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} placeholder="123456 or XXXXX-XXXXX" />
                  </label>
                )}
              </>
            )}
            <button type="submit" className="shopifyBtnPrimary" disabled={submitting} style={{ padding: "11px 16px" }}>
              {submitting ? "Joining Workspace..." : `Accept & Join ${invite.workspaceName}`}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
