export const metadata = {
  title: "Page Not Found",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "32px", background: "#f8faf8", color: "#132f22" }}>
      <div style={{ maxWidth: 440, textAlign: "center", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 32 }}>
        <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", color: "#64748b", margin: "0 0 8px" }}>404</p>
        <h1 style={{ margin: "0 0 10px", fontSize: 24 }}>Page not found</h1>
        <p style={{ color: "#475569", fontSize: 14, marginBottom: 20 }}>
          This route does not exist in your CommerceOS workspace.
        </p>
        <a
          href="/"
          style={{
            display: "inline-block",
            background: "#173d29",
            color: "#fff",
            textDecoration: "none",
            borderRadius: 8,
            padding: "10px 18px",
            fontWeight: 600,
          }}
        >
          Return to Dashboard
        </a>
      </div>
    </main>
  );
}
