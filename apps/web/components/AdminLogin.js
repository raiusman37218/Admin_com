"use client";

import { useState } from "react";
import { apiFetch } from "../lib/apiClient";

export default function AdminLogin() {
  const [mode, setMode] = useState("login"); // "login" | "register"
  const [name, setName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (loading) return;
    setError("");
    setLoading(true);

    try {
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
        throw new Error(result.error || "Authentication failed. Check your credentials.");
      }
      window.location.reload();
    } catch (loginError) {
      setError(loginError.message);
      setPassword("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="adminLoginShell">
      <form className="adminLoginCard" onSubmit={handleSubmit}>
        <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 48, height: 48, borderRadius: 12 }} />
        <p>MULTI-TENANT E-COMMERCE PLATFORM</p>
        <h1>{mode === "register" ? "Create Business Workspace" : "Sign in"}</h1>

        <div style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
          <button
            type="button"
            onClick={() => { setMode("login"); setError(""); }}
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
            onClick={() => { setMode("register"); setError(""); }}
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

        {error && <span>{error}</span>}
        <button type="submit" disabled={loading}>
          {loading
            ? "Please wait..."
            : mode === "register"
              ? "Launch Workspace"
              : "Open Dashboard"}
        </button>
      </form>
    </main>
  );
}
