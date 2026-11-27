"use client";

import { useEffect } from "react";
import { RefreshCw } from "lucide-react";

export default function Error({ error, reset }) {
  useEffect(() => {
    console.error("Dashboard error boundary caught:", error);
  }, [error]);

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: "32px",
        background: "#fafafc",
        color: "#11141c",
        fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      }}
    >
      <div
        style={{
          maxWidth: 460,
          width: "100%",
          textAlign: "center",
          background: "#ffffff",
          border: "1px solid #e5e8f0",
          borderRadius: 14,
          padding: "36px 32px",
          boxShadow: "0 12px 32px rgba(17, 20, 28, 0.06)",
        }}
      >
        <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 36, height: 36, margin: "0 auto 14px", display: "block" }} />
        <p style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: "0.1em", color: "#2447c5", margin: "0 0 8px" }}>COMMERCEOS</p>
        <h1 style={{ margin: "0 0 10px", fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" }}>Something went wrong</h1>
        <p style={{ color: "#5a6376", fontSize: 14, lineHeight: 1.55, marginBottom: 22 }}>
          {error?.message || "An unexpected error occurred while rendering this workspace."}
        </p>
        <div style={{ display: "flex", justifyContent: "center", gap: 10 }}>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              background: "#2447c5",
              color: "#ffffff",
              border: "none",
              borderRadius: 8,
              padding: "10px 18px",
              fontSize: 13.5,
              fontWeight: 600,
              cursor: "pointer",
              boxShadow: "inset 0 1px 0 rgba(255,255,255,0.16), 0 1px 2px rgba(17,20,28,0.12)",
            }}
          >
            <RefreshCw size={15} /> Reload View
          </button>
          <a
            href="/workspace"
            style={{
              display: "inline-flex",
              alignItems: "center",
              background: "#ffffff",
              color: "#2d3444",
              border: "1px solid #d1d6e2",
              borderRadius: 8,
              padding: "10px 16px",
              fontSize: 13.5,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            Back to Workspace
          </a>
        </div>
      </div>
    </main>
  );
}
