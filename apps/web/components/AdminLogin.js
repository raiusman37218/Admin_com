"use client";

import { useEffect, useState } from "react";
import { apiFetch, extractApiError } from "../lib/apiClient";

export default function AdminLogin() {
  const [mode, setMode] = useState("login"); // "login" | "register" | "mfa" | "forgot" | "reset"
  const [name, setName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("resetToken");
    if (token) {
      setResetToken(token);
      setMode("reset");
    }
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    if (loading) return;
    setError("");
    setNotice("");
    setLoading(true);

    try {
      if (mode === "mfa") {
        const response = await apiFetch("/api/v1/auth/2fa/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challengeToken,
            code: totpCode.trim(),
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(extractApiError(result, "Invalid 2FA authenticator or recovery code."));
        }
        window.location.reload();
        return;
      }

      if (mode === "forgot") {
        const response = await apiFetch("/api/v1/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim() }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(extractApiError(result, "Unable to process password reset request."));
        }
        setNotice(
          result.message ||
            "If an account exists for this email, password reset instructions have been sent.",
        );
        return;
      }

      if (mode === "reset") {
        const response = await apiFetch("/api/v1/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: resetToken.trim(),
            newPassword,
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(extractApiError(result, "Password reset failed. Request a new link."));
        }
        setNotice(result.message || "Password reset complete. You can now sign in.");
        setNewPassword("");
        setResetToken("");
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", "/");
        }
        setMode("login");
        return;
      }

      const endpoint = mode === "register" ? "/api/v1/auth/register" : "/api/v1/auth/login";
      const payload =
        mode === "register"
          ? {
              name: name.trim(),
              workspaceName: workspaceName.trim(),
              currencyCode,
              email: email.trim(),
              password,
            }
          : { email: email.trim(), password };

      const response = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(extractApiError(result, "Authentication failed. Check your credentials."));
      }

      if (result.requires2fa && result.challengeToken) {
        setChallengeToken(result.challengeToken);
        setTotpCode("");
        setPassword("");
        setMode("mfa");
        return;
      }

      window.location.reload();
    } catch (loginError) {
      setError(loginError.message);
      if (mode === "login") setPassword("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="adminLoginShell">
      <form className="adminLoginCard" onSubmit={handleSubmit}>
        <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 48, height: 48, borderRadius: 12 }} />
        <p>MULTI-TENANT E-COMMERCE PLATFORM</p>
        <h1>
          {mode === "register"
            ? "Create Business Workspace"
            : mode === "mfa"
              ? "Two-Factor Verification"
              : mode === "forgot"
                ? "Reset Password"
                : mode === "reset"
                  ? "Choose New Password"
                  : "Sign in"}
        </h1>

        {(mode === "login" || mode === "register") && (
          <div style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
            <button
              type="button"
              onClick={() => { setMode("login"); setError(""); setNotice(""); }}
              style={{
                flex: 1,
                padding: "8px",
                borderRadius: "8px",
                border: "1px solid #cbd5e1",
                background: mode === "login" ? "#173d29" : "#fff",
                color: mode === "login" ? "#fff" : "#334155",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode("register"); setError(""); setNotice(""); }}
              style={{
                flex: 1,
                padding: "8px",
                borderRadius: "8px",
                border: "1px solid #cbd5e1",
                background: mode === "register" ? "#173d29" : "#fff",
                color: mode === "register" ? "#fff" : "#334155",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              New Workspace
            </button>
          </div>
        )}

        {mode === "mfa" && (
          <>
            <p style={{ margin: "0 0 8px", fontSize: "13px", color: "#475569", textTransform: "none", letterSpacing: 0 }}>
              Enter the 6-digit code from your authenticator app or a 10-character recovery code.
            </p>
            <label>
              Authenticator or Recovery Code
              <input
                autoFocus
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456 or XXXXX-XXXXX"
                required
              />
            </label>
          </>
        )}

        {mode === "forgot" && (
          <label>
            Work Email
            <input
              autoFocus
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@company.com"
              required
            />
          </label>
        )}

        {mode === "reset" && (
          <>
            <label>
              Reset Token
              <input
                type="text"
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                placeholder="Paste reset token"
                required
              />
            </label>
            <label>
              New Password (min 10 characters)
              <input
                autoFocus
                type="password"
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 10 characters"
                required
              />
            </label>
          </>
        )}

        {mode === "register" && (
          <>
            <label>
              Your Name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex Rivera"
                required
              />
            </label>
            <label>
              Business / Workspace Name
              <input
                type="text"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="Acme Retail Group"
                required
              />
            </label>
            <label>
              Default Currency
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value)}
                style={{ padding: "10px", borderRadius: "8px", border: "1px solid #d1d5db" }}
              >
                {["USD", "EUR", "GBP", "PKR", "AED", "SAR", "CAD", "AUD", "INR"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
          </>
        )}

        {(mode === "login" || mode === "register") && (
          <>
            <label>
              Work Email
              <input
                autoFocus
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@company.com"
                required
              />
            </label>
            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={mode === "register" ? "At least 10 characters" : "Enter your password"}
                minLength={mode === "register" ? 10 : 1}
                required
              />
            </label>
          </>
        )}

        {notice && (
          <div style={{ padding: "10px 12px", borderRadius: "8px", background: "#ecfdf5", color: "#065f46", fontSize: "13px" }}>
            {notice}
          </div>
        )}
        {error && <span>{error}</span>}
        <button type="submit" disabled={loading}>
          {loading
            ? "Please wait..."
            : mode === "register"
              ? "Launch Workspace"
              : mode === "mfa"
                ? "Verify & Sign In"
                : mode === "forgot"
                  ? "Send Reset Link"
                  : mode === "reset"
                    ? "Save New Password"
                    : "Open Dashboard"}
        </button>

        {mode === "login" && (
          <button
            type="button"
            onClick={() => { setMode("forgot"); setError(""); setNotice(""); }}
            style={{
              marginTop: "6px",
              background: "transparent",
              border: "none",
              color: "#173d29",
              fontSize: "12.5px",
              cursor: "pointer",
              textDecoration: "underline",
            }}
          >
            Forgot your password?
          </button>
        )}

        {(mode === "mfa" || mode === "forgot" || mode === "reset") && (
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setChallengeToken("");
              setTotpCode("");
              setError("");
              setNotice("");
            }}
            style={{
              marginTop: "6px",
              background: "transparent",
              border: "none",
              color: "#475569",
              fontSize: "12.5px",
              cursor: "pointer",
            }}
          >
            Back to Sign In
          </button>
        )}
      </form>
    </main>
  );
}
