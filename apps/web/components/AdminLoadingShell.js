export default function AdminLoadingShell() {
  return (
    <div className="adminShell adminLoadingShell" aria-busy="true" aria-live="polite">
      <aside className="adminSidebar adminLoadingSidebar">
        <div className="adminLoadingBrand">
          <div className="adminSkeleton adminLoadingMark" />
          <div className="adminSkeleton adminLoadingBrandName" />
        </div>
        <div className="adminLoadingNavigation">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="adminSkeleton adminLoadingNavItem" />
          ))}
        </div>
        <div className="adminSkeleton adminLoadingAccount" />
      </aside>
      <main className="adminMain">
        <header className="adminTopbar adminLoadingTopbar">
          <div className="adminSkeleton adminLoadingSearch" />
        </header>
        <section style={{ padding: "24px", display: "grid", gap: "16px" }}>
          <div className="adminSkeleton" style={{ height: 34, width: 220, borderRadius: 8 }} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "14px" }}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="adminSkeleton" style={{ height: 112, borderRadius: 12 }} />
            ))}
          </div>
          <div className="adminSkeleton" style={{ height: 320, borderRadius: 12 }} />
        </section>
      </main>
    </div>
  );
}
