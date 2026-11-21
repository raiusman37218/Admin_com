"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Boxes, Command, FileText, Package, Search, Settings, ShoppingBag, Users, X } from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

const QUICK_ROUTES = [
  { section: "Dashboard", label: "Dashboard Overview", keywords: "home overview sales metrics", icon: FileText },
  { section: "Analytics", label: "11-Report Analytics & Multi-Currency P&L", keywords: "analytics reports pnl roas cohort funnel tax fx", icon: FileText },
  { section: "Orders", label: "Orders", keywords: "orders fulfillment cod invoices", icon: ShoppingBag },
  { section: "COD Queue", label: "COD Confirmation & Risk Queue", keywords: "cod confirmation risk verify whatsapp duplicate", icon: ShoppingBag },
  { section: "Returns & RMA", label: "Returns, Exchanges & Refunds (RMA)", keywords: "returns rma refund exchange restock qc", icon: Package },
  { section: "Products", label: "Products Catalog", keywords: "products sku variants bundles", icon: Package },
  { section: "Categories", label: "Categories & Collections", keywords: "categories collections", icon: Boxes },
  { section: "Inventory", label: "Inventory & Warehouses", keywords: "inventory stock warehouses transfers purchase orders", icon: Boxes },
  { section: "Customers", label: "Customers CRM", keywords: "customers buyers crm 360 segments risk merge", icon: Users },
  { section: "Finances", label: "Finances & Cashbook", keywords: "finances ledger pnl cash accounts", icon: FileText },
  { section: "Shipping Hub", label: "Unified Shipping Hub", keywords: "shipping hub awb ndr routing labels tracking", icon: Package },
  { section: "Couriers", label: "Shipping & Couriers", keywords: "couriers shipping tracking", icon: FileText },
  { section: "Apps & Plugins", label: "Apps & Plugins", keywords: "plugins webhooks automation", icon: FileText },
  { section: "Events", label: "Pixel & Events", keywords: "events meta pixel capi", icon: FileText },
  { section: "Settings", label: "Settings, Team & Audit Logs", keywords: "settings workspace store team roles audit health", icon: Settings },
];

export default function CommandPalette({
  isOpen,
  onClose,
  onNavigate,
  onOpenOrder,
  manufacturingEnabled = false,
  canNavigateSection,
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState({ orders: [], products: [], customers: [] });
  const [searching, setSearching] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setResults({ orders: [], products: [], customers: [] });
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults({ orders: [], products: [], customers: [] });
      setSearching(false);
      return undefined;
    }

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/v1/search?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data?.success) {
          setResults({
            orders: data.orders || [],
            products: data.products || [],
            customers: data.customers || [],
          });
        }
      } catch {
        // Ignore transient search failures
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, isOpen]);

  if (!isOpen) return null;

  const qLower = query.trim().toLowerCase();
  const routeList = [
    ...QUICK_ROUTES,
    ...(manufacturingEnabled
      ? [{ section: "Price Calculator", label: "Margin & Cost Calculator", keywords: "calculator margin cost", icon: FileText }]
      : []),
  ].filter(
    (r) =>
      (!canNavigateSection || canNavigateSection(r.section)) &&
      (!qLower || `${r.label} ${r.keywords}`.toLowerCase().includes(qLower))
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global Command Palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10500,
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "10vh",
      }}
    >
      <div
        style={{
          width: "min(640px, 94vw)",
          background: "#ffffff",
          borderRadius: "14px",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.3)",
          border: "1px solid #e2e8f0",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "14px 16px", borderBottom: "1px solid #e2e8f0" }}>
          <Search size={18} color="#475569" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
            }}
            placeholder="Search orders, SKUs, barcodes, customers, or jump to a module..."
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              fontSize: "14.5px",
              color: "#0f172a",
              background: "transparent",
            }}
          />
          <kbd style={{ fontSize: "11px", padding: "2px 6px", borderRadius: "4px", background: "#f1f5f9", color: "#475569", border: "1px solid #cbd5e1" }}>
            ESC
          </kbd>
          <button type="button" onClick={onClose} aria-label="Close search" style={{ background: "none", border: "none", cursor: "pointer", color: "#64748b" }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ maxHeight: "62vh", overflowY: "auto", padding: "10px" }}>
          {searching && (
            <div style={{ padding: "8px 12px", fontSize: "12.5px", color: "#64748b" }}>Searching workspace...</div>
          )}

          {results.orders.length > 0 && (
            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", padding: "4px 10px", textTransform: "uppercase" }}>
                Orders
              </div>
              {results.orders.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onOpenOrder) onOpenOrder(o);
                    else onNavigate("Orders");
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  className="cmdPaletteRow"
                >
                  <div>
                    <b style={{ fontSize: "13px", color: "#0f172a" }}>#{o.orderNumber}</b>{" "}
                    <span style={{ fontSize: "12.5px", color: "#475569" }}>— {o.customer}</span>
                  </div>
                  <span style={{ fontSize: "12px", color: "#0f766e", fontWeight: 600 }}>
                    {formatTenantMoney((o.totalMinor || 0) / 100, o.currencyCode)} · {o.status}
                  </span>
                </button>
              ))}
            </div>
          )}

          {results.products.length > 0 && (
            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", padding: "4px 10px", textTransform: "uppercase" }}>
                Products
              </div>
              {results.products.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate("Products", { search: p.title });
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  className="cmdPaletteRow"
                >
                  <div>
                    <b style={{ fontSize: "13px", color: "#0f172a" }}>{p.title}</b>{" "}
                    {p.brand && <span style={{ fontSize: "12px", color: "#64748b" }}>({p.brand})</span>}
                  </div>
                  <span style={{ fontSize: "12px", color: "#475569" }}>
                    {p.sku || "No SKU"} · {p.status}
                  </span>
                </button>
              ))}
            </div>
          )}

          {results.customers.length > 0 && (
            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", padding: "4px 10px", textTransform: "uppercase" }}>
                Customers
              </div>
              {results.customers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate("Customers");
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  className="cmdPaletteRow"
                >
                  <div>
                    <b style={{ fontSize: "13px", color: "#0f172a" }}>{c.fullName}</b>{" "}
                    <span style={{ fontSize: "12px", color: "#64748b" }}>{c.email || c.phone || ""}</span>
                  </div>
                  <span style={{ fontSize: "12px", color: "#475569" }}>{c.city || "—"}</span>
                </button>
              ))}
            </div>
          )}

          <div>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", padding: "4px 10px", textTransform: "uppercase", display: "flex", alignItems: "center", gap: "5px" }}>
              <Command size={11} /> Navigation
            </div>
            {routeList.map((r) => {
              const Icon = r.icon;
              return (
                <button
                  key={r.section}
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate(r.section);
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "9px 12px",
                    borderRadius: "8px",
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  className="cmdPaletteRow"
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "9px", fontSize: "13px", fontWeight: 600, color: "#1e293b" }}>
                    <Icon size={15} color="#0f766e" /> {r.label}
                  </span>
                  <ArrowRight size={14} color="#94a3b8" />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
