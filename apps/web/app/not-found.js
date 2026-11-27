export const metadata = {
  title: "Page Not Found",
  robots: { index: false, follow: false },
};

export default function NotFound() {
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
          maxWidth: 440,
          width: "100%",
          textAlign: "center",
          background: "#ffffff",
          border: "1px solid #e5e8f0",
          borderRadius: 14,
          padding: "36px 32px",
          boxShadow: "0 12px 32px rgba(17, 20, 28, 0.06)",
        }}
      >
        <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", color: "#2447c5", margin: "0 0 8px" }}>404</p>
        <h1 style={{ margin: "0 0 10px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>Page not found</h1>
        <p style={{ color: "#5a6376", fontSize: 14, lineHeight: 1.55, marginBottom: 22 }}>
          This route does not exist in your CommerceOS workspace.
        </p>
        <div style={{ display: "flex", justifyContent: "center", gap: 10, flexWrap: "wrap" }}>
          <a
            href="/workspace"
            style={{
              display: "inline-block",
              background: "#2447c5",
              color: "#ffffff",
              textDecoration: "none",
              borderRadius: 8,
              padding: "10px 18px",
              fontSize: 13.5,
              fontWeight: 600,
              boxShadow: "inset 0 1px 0 rgba(255,255,255,0.16), 0 1px 2px rgba(17,20,28,0.12)",
            }}
          >
            Return to Workspace
          </a>
          <a
            href="/"
            style={{
              display: "inline-block",
              background: "#ffffff",
              color: "#2d3444",
              textDecoration: "none",
              border: "1px solid #d1d6e2",
              borderRadius: 8,
              padding: "10px 16px",
              fontSize: 13.5,
              fontWeight: 600,
            }}
          >
            Go to Website
          </a>
        </div>
      </div>
    </main>
  );
}
