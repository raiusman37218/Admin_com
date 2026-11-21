"use client";

import { useEffect } from "react";
import { RefreshCw } from "lucide-react";

export default function Error({ error, reset }) {
  useEffect(() => {
    console.error("Dashboard error boundary caught:", error);
  }, [error]);

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "32px", background: "#f8faf8", color: "#132f22" }}>
      <div style={{ maxWidth: 460, textAlign: "center", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 32 }}>
        <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", color: "#64748b", margin: "0 0 8px" }}>COMMERCEOS</p>
        <h1 style={{ margin: "0 0 10px", fontSize: 24 }}>Something went wrong</h1>
        <p style={{ color: "#475569", fontSize: 14, marginBottom: 20 }}>
          {error?.message || "An unexpected error occurred while rendering this workspace."}
        </p>
        <button
          type="button"
          onClick={() => reset()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            background: "#173d29",
            color: "#fff",
            border: "none",
            borderRadius: 8,
            padding: "10px 18px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <RefreshCw size={15} /> Reload View
        </button>
      </div>
    </main>
  );
}
