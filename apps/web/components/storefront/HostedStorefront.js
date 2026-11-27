"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  CreditCard,
  Landmark,
  Loader2,
  MapPin,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingBag,
  Tag,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function money(minor, currencyCode = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, currencyCode);
}

export default function HostedStorefront({ storeSlug }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [selectedVariantByProduct, setSelectedVariantByProduct] = useState({});

  // Cart & Checkout Drawer
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState("cart"); // "cart" | "checkout" | "confirmed"

  // Coupon state
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState(null);
  const [couponError, setCouponError] = useState("");
  const [validatingCoupon, setValidatingCoupon] = useState(false);

  // Checkout form state
  const [form, setForm] = useState({
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    postalCode: "",
    paymentMethod: "cod",
    paymentReference: "",
    notes: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [confirmedOrder, setConfirmedOrder] = useState(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/v1/public/store/${encodeURIComponent(storeSlug)}/catalog`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Unable to load storefront."));
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [storeSlug]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const store = data?.store;
  const currency = store?.currencyCode || "USD";
  const accentColor = store?.branding?.accentColor || "#2447c5";
  const displayBrandName = store?.branding?.brandName || store?.name || "Store";
  const displayTagline = store?.branding?.tagline || `Official Store · ${currency}`;

  const filteredProducts = useMemo(() => {
    const list = data?.products || [];
    const q = search.trim().toLowerCase();
    return list.filter((p) => {
      if (activeCategory !== "all" && p.categoryId !== activeCategory) return false;
      if (q && !`${p.title} ${p.brand} ${p.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data?.products, activeCategory, search]);

  function getActiveVariant(product) {
    const vars = product.variants || [];
    if (!vars.length) return null;
    const chosenId = selectedVariantByProduct[product.id];
    return vars.find((v) => v.id === chosenId) || vars[0];
  }

  function addToCart(product) {
    const variant = getActiveVariant(product);
    const key = variant ? variant.id : product.id;
    const unitPriceMinor = variant ? variant.priceMinor : product.basePriceMinor;
    const maxStock = variant ? variant.availableStock : product.availableStock;

    setCart((prev) => {
      const existing = prev.find((i) => i.key === key);
      if (existing) {
        const nextQty = maxStock > 0 ? Math.min(maxStock, existing.quantity + 1) : existing.quantity + 1;
        return prev.map((i) => (i.key === key ? { ...i, quantity: nextQty } : i));
      }
      return [
        ...prev,
        {
          key,
          productId: product.id,
          variantId: variant?.id || null,
          title: product.title,
          variantLabel: variant?.title || "Default",
          unitPriceMinor,
          imageUrl: variant?.imageUrl || product.mediaUrls?.[0] || null,
          quantity: 1,
          maxStock,
        },
      ];
    });
    setCheckoutStep("cart");
    setCartOpen(true);
  }

  function updateQty(key, delta) {
    setCart((prev) =>
      prev
        .map((it) => {
          if (it.key !== key) return it;
          const next = it.quantity + delta;
          if (next <= 0) return null;
          if (it.maxStock > 0 && next > it.maxStock) return it;
          return { ...it, quantity: next };
        })
        .filter(Boolean),
    );
  }

  const cartCount = cart.reduce((s, it) => s + it.quantity, 0);
  const subtotalMinor = cart.reduce((s, it) => s + it.unitPriceMinor * it.quantity, 0);
  const shippingMinor = useMemo(() => {
    if (!store || subtotalMinor <= 0) return 0;
    if (store.freeShippingThresholdMinor > 0 && subtotalMinor >= store.freeShippingThresholdMinor) {
      return 0;
    }
    return store.standardShippingMinor || 0;
  }, [store, subtotalMinor]);

  const discountMinor = appliedCoupon?.discountMinor || 0;
  const totalMinor = Math.max(0, subtotalMinor - discountMinor + shippingMinor);

  async function handleApplyCoupon(e) {
    e.preventDefault();
    if (!couponInput.trim() || validatingCoupon) return;
    setValidatingCoupon(true);
    setCouponError("");
    try {
      const res = await fetch(`/api/v1/public/store/${encodeURIComponent(storeSlug)}/validate-coupon`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: couponInput.trim(), subtotalMinor }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Invalid coupon code."));
      setAppliedCoupon(json.coupon);
    } catch (err) {
      setAppliedCoupon(null);
      setCouponError(err.message);
    } finally {
      setValidatingCoupon(false);
    }
  }

  async function handleCheckoutSubmit(e) {
    e.preventDefault();
    if (!cart.length || submitting) return;
    setSubmitting(true);
    setCheckoutError("");
    try {
      const res = await fetch(`/api/v1/public/store/${encodeURIComponent(storeSlug)}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cart.map((i) => ({
            productId: i.productId,
            variantId: i.variantId || undefined,
            quantity: i.quantity,
          })),
          ...form,
          couponCode: appliedCoupon?.code || undefined,
          idempotencyKey: `sf-${storeSlug}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Unable to complete checkout."));

      setConfirmedOrder(json.order);
      setCart([]);
      setAppliedCoupon(null);
      setCouponInput("");
      setCheckoutStep("confirmed");
      loadCatalog();
    } catch (err) {
      setCheckoutError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", color: "#5a6376" }}>
        <span><Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} /> Loading storefront...</span>
      </main>
    );
  }

  if (error || !store) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px" }}>
        <div style={{ maxWidth: 440, width: "100%", background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: 14, padding: 32, textAlign: "center", display: "grid", gap: 12 }}>
          <Package size={32} color="#2447c5" style={{ margin: "0 auto" }} />
          <h1 style={{ margin: 0, fontSize: 22, color: "#11141c" }}>Storefront Unavailable</h1>
          <p style={{ margin: 0, fontSize: 13.5, color: "#5a6376" }}>{error || "This storefront could not be found."}</p>
          <a href="/" className="shopifyBtnPrimary" style={{ justifyContent: "center", padding: "10px 16px" }}>
            Go to CommerceOS Home
          </a>
        </div>
      </main>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: "#fafafc", color: "#11141c", fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      {/* Sticky Brand Header */}
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 40,
          background: "rgba(255, 255, 255, 0.94)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid #e5e8f0",
        }}
      >
        <div style={{ maxWidth: "1220px", margin: "0 auto", padding: "0 24px", height: "66px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "11px", minWidth: 0 }}>
            <img src={store.logoUrl || "/brand-mark.svg"} alt={store.name} style={{ width: 32, height: 32, borderRadius: 8, objectFit: "cover" }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "16px", fontWeight: 750, color: "#11141c", letterSpacing: "-0.02em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {displayBrandName}
              </div>
              <div style={{ fontSize: "11.5px", color: "#5a6376" }}>{displayTagline}</div>
            </div>
          </div>

          <div style={{ flex: "1 1 280px", maxWidth: "380px", display: "flex", alignItems: "center", gap: "8px", background: "#f4f6fb", border: "1px solid #e5e8f0", borderRadius: "9px", padding: "0 12px" }}>
            <Search size={14} color="#5a6376" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products..."
              style={{ border: "none", outline: "none", background: "transparent", padding: "8px 0", width: "100%", fontSize: "13px" }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <a
              href="/returns"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "8px 12px",
                borderRadius: "8px",
                border: "1px solid #e5e8f0",
                background: "#ffffff",
                color: "#2d3444",
                fontSize: "12.5px",
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              Returns
            </a>
            <a
              href="/track"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "8px 12px",
                borderRadius: "8px",
                border: "1px solid #e5e8f0",
                background: "#ffffff",
                color: "#2d3444",
                fontSize: "12.5px",
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              <Truck size={14} color={accentColor} /> Track Order
            </a>
            <button
              type="button"
              onClick={() => { setCheckoutStep("cart"); setCartOpen(true); }}
              className="shopifyBtnPrimary"
              style={{ padding: "8px 14px", fontSize: "13px" }}
            >
              <ShoppingBag size={15} /> Bag ({cartCount})
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main style={{ maxWidth: "1220px", margin: "0 auto", padding: "28px 24px 72px", display: "grid", gap: "24px" }}>
        {/* Clean Brand Intro Banner */}
        <section
          style={{
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: "14px",
            padding: "24px 28px",
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "16px",
          }}
        >
          <div style={{ maxWidth: "640px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.09em", color: "#2447c5" }}>
              Direct Brand Storefront
            </span>
            <h1 style={{ margin: "6px 0 6px", fontSize: "26px", fontWeight: 800, letterSpacing: "-0.025em", color: "#11141c" }}>
              Shop {store.name}
            </h1>
            <p style={{ margin: 0, fontSize: "14px", color: "#5a6376", lineHeight: 1.5 }}>
              Real-time stock availability, verified Cash on Delivery &amp; prepaid checkout, and live courier tracking on every order.
            </p>
          </div>
          {store.freeShippingThresholdMinor > 0 && (
            <div style={{ padding: "10px 14px", borderRadius: "10px", background: "#eef2ff", border: "1px solid #ccd7ff", color: "#2447c5", fontSize: "12.5px", fontWeight: 650 }}>
              Free shipping on orders above {money(store.freeShippingThresholdMinor, currency)}
            </div>
          )}
        </section>

        {/* Category Filter Pills */}
        {(data?.categories || []).length > 0 && (
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setActiveCategory("all")}
              style={{
                padding: "7px 14px",
                borderRadius: "999px",
                border: activeCategory === "all" ? "1px solid #2447c5" : "1px solid #e5e8f0",
                background: activeCategory === "all" ? "#2447c5" : "#ffffff",
                color: activeCategory === "all" ? "#ffffff" : "#2d3444",
                fontSize: "12.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              All Products
            </button>
            {(data.categories || []).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setActiveCategory(c.id)}
                style={{
                  padding: "7px 14px",
                  borderRadius: "999px",
                  border: activeCategory === c.id ? "1px solid #2447c5" : "1px solid #e5e8f0",
                  background: activeCategory === c.id ? "#2447c5" : "#ffffff",
                  color: activeCategory === c.id ? "#ffffff" : "#2d3444",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        {/* Product Grid */}
        {filteredProducts.length === 0 ? (
          <div style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "52px 24px", textAlign: "center", color: "#5a6376" }}>
            <Package size={32} color="#8a93a6" style={{ marginBottom: "10px" }} />
            <div style={{ fontSize: "16px", fontWeight: 700, color: "#11141c" }}>No products listed yet</div>
            <p style={{ margin: "6px 0 0", fontSize: "13.5px" }}>
              Add active products in your CommerceOS Workspace catalog and they will appear here automatically.
            </p>
          </div>
        ) : (
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "18px" }}>
            {filteredProducts.map((product) => {
              const activeVar = getActiveVariant(product);
              const priceMinor = activeVar ? activeVar.priceMinor : product.basePriceMinor;
              const compareMinor = activeVar?.compareAtMinor || product.compareAtMinor;
              const stock = activeVar ? activeVar.availableStock : product.availableStock;
              const img = activeVar?.imageUrl || product.mediaUrls?.[0] || "/brand-mark.svg";

              return (
                <article
                  key={product.id}
                  style={{
                    background: "#ffffff",
                    border: "1px solid #e5e8f0",
                    borderRadius: "14px",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    boxShadow: "0 1px 2px rgba(17, 20, 28, 0.03)",
                  }}
                >
                  <div>
                    <div style={{ position: "relative", aspectRatio: "4 / 3", background: "#f4f6fb", overflow: "hidden" }}>
                      <img src={img} alt={product.title} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      {product.isNew && (
                        <span style={{ position: "absolute", top: 10, left: 10, padding: "3px 8px", borderRadius: "999px", background: "#2447c5", color: "#ffffff", fontSize: "10.5px", fontWeight: 700 }}>
                          New
                        </span>
                      )}
                      {stock <= 0 && (
                        <span style={{ position: "absolute", top: 10, right: 10, padding: "3px 8px", borderRadius: "999px", background: "#11141c", color: "#ffffff", fontSize: "10.5px", fontWeight: 700 }}>
                          Sold Out
                        </span>
                      )}
                    </div>

                    <div style={{ padding: "16px", display: "grid", gap: "8px" }}>
                      <div style={{ fontSize: "15px", fontWeight: 700, color: "#11141c", lineHeight: 1.3 }}>{product.title}</div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: "8px" }}>
                        <strong style={{ fontSize: "16px", color: "#2447c5", fontWeight: 800 }}>
                          {money(priceMinor, currency)}
                        </strong>
                        {compareMinor && compareMinor > priceMinor && (
                          <span style={{ fontSize: "12.5px", color: "#8a93a6", textDecoration: "line-through" }}>
                            {money(compareMinor, currency)}
                          </span>
                        )}
                      </div>

                      {(product.variants || []).length > 1 && (
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", marginTop: "2px" }}>
                          {product.variants.map((v) => {
                            const selected = activeVar?.id === v.id;
                            return (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() =>
                                  setSelectedVariantByProduct((prev) => ({ ...prev, [product.id]: v.id }))
                                }
                                style={{
                                  padding: "4px 9px",
                                  borderRadius: "6px",
                                  border: selected ? "1px solid #2447c5" : "1px solid #e5e8f0",
                                  background: selected ? "#eef2ff" : "#ffffff",
                                  color: selected ? "#2447c5" : "#2d3444",
                                  fontSize: "11.5px",
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}
                              >
                                {v.title}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div style={{ padding: "0 16px 16px" }}>
                    <button
                      type="button"
                      disabled={stock <= 0 && (product.variants || []).length > 0}
                      onClick={() => addToCart(product)}
                      className="shopifyBtnPrimary"
                      style={{ width: "100%", justifyContent: "center", padding: "9px 14px" }}
                    >
                      <ShoppingBag size={14} /> {stock <= 0 && (product.variants || []).length > 0 ? "Out of Stock" : "Add to Bag"}
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>

      {/* Slide-Over Cart & 1-Page Checkout Drawer */}
      {cartOpen && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget && !submitting) setCartOpen(false); }}
          style={{ position: "fixed", inset: 0, zIndex: 10400, background: "rgba(17, 20, 28, 0.48)", backdropFilter: "blur(3px)", display: "flex", justifyContent: "flex-end" }}
        >
          <div style={{ width: "min(480px, 100vw)", height: "100%", background: "#ffffff", overflowY: "auto", padding: "22px", display: "flex", flexDirection: "column", gap: "16px", boxShadow: "-10px 0 36px rgba(17,20,28,0.2)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e5e8f0", paddingBottom: "12px" }}>
              <h2 style={{ margin: 0, fontSize: "17px", fontWeight: 750, color: "#11141c" }}>
                {checkoutStep === "confirmed" ? "Order Confirmed" : checkoutStep === "checkout" ? "Express Checkout" : `Your Bag (${cartCount})`}
              </h2>
              <button type="button" className="shopifyRowBtn" onClick={() => setCartOpen(false)} aria-label="Close bag"><X size={16} /></button>
            </div>

            {/* STEP 1: CART */}
            {checkoutStep === "cart" && (
              <>
                {cart.length === 0 ? (
                  <div style={{ padding: "40px 16px", textAlign: "center", color: "#8a93a6", fontSize: "13.5px" }}>
                    Your bag is empty. Add products from the catalog to check out.
                  </div>
                ) : (
                  <>
                    <div style={{ display: "grid", gap: "10px" }}>
                      {cart.map((item) => (
                        <div key={item.key} style={{ display: "flex", gap: "12px", alignItems: "center", padding: "10px", borderRadius: "10px", border: "1px solid #e5e8f0" }}>
                          <img src={item.imageUrl || "/brand-mark.svg"} alt={item.title} style={{ width: 52, height: 52, borderRadius: 8, objectFit: "cover", background: "#f4f6fb" }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: "13.5px", fontWeight: 650, color: "#11141c", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</div>
                            <div style={{ fontSize: "11.5px", color: "#5a6376" }}>{item.variantLabel} · {money(item.unitPriceMinor, currency)}</div>
                          </div>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                            <button type="button" className="shopifyRowBtn" onClick={() => updateQty(item.key, -1)} style={{ padding: "4px" }}><Minus size={12} /></button>
                            <strong style={{ minWidth: "20px", textAlign: "center", fontSize: "13px" }}>{item.quantity}</strong>
                            <button type="button" className="shopifyRowBtn" onClick={() => updateQty(item.key, 1)} style={{ padding: "4px" }}><Plus size={12} /></button>
                            <button type="button" onClick={() => updateQty(item.key, -item.quantity)} style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", padding: "4px" }}><Trash2 size={14} /></button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Coupon Input */}
                    <form onSubmit={handleApplyCoupon} style={{ display: "flex", gap: "8px" }}>
                      <input
                        className="shopifyInput"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                        placeholder="Discount / Coupon code"
                        style={{ flex: 1 }}
                      />
                      <button type="submit" className="shopifyBtnSecondary" disabled={validatingCoupon}>
                        <Tag size={13} /> {validatingCoupon ? "..." : "Apply"}
                      </button>
                    </form>
                    {couponError && <div style={{ fontSize: "12px", color: "#b91c1c" }}>{couponError}</div>}
                    {appliedCoupon && (
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", background: "#eef2ff", borderRadius: "8px", fontSize: "12.5px", color: "#2447c5", fontWeight: 600 }}>
                        <span>Applied: {appliedCoupon.label} (-{money(appliedCoupon.discountMinor, currency)})</span>
                        <button type="button" onClick={() => { setAppliedCoupon(null); setCouponInput(""); }} style={{ background: "none", border: "none", color: "#2447c5", cursor: "pointer" }}><X size={13} /></button>
                      </div>
                    )}

                    {/* Summary */}
                    <div style={{ background: "#f4f6fb", borderRadius: "10px", padding: "14px", display: "grid", gap: "6px", fontSize: "13px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>Subtotal</span><strong>{money(subtotalMinor, currency)}</strong></div>
                      {discountMinor > 0 && <div style={{ display: "flex", justifyContent: "space-between", color: "#2447c5" }}><span>Discount</span><strong>-{money(discountMinor, currency)}</strong></div>}
                      <div style={{ display: "flex", justifyContent: "space-between" }}><span>Shipping</span><strong>{shippingMinor === 0 ? "Free" : money(shippingMinor, currency)}</strong></div>
                      <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #e5e8f0", paddingTop: "8px", fontSize: "15px" }}>
                        <strong>Total</strong><strong style={{ color: "#2447c5" }}>{money(totalMinor, currency)}</strong>
                      </div>
                    </div>

                    <button type="button" className="shopifyBtnPrimary" onClick={() => setCheckoutStep("checkout")} style={{ width: "100%", justifyContent: "center", padding: "11px 16px" }}>
                      Proceed to Checkout · {money(totalMinor, currency)}
                    </button>
                  </>
                )}
              </>
            )}

            {/* STEP 2: 1-PAGE CHECKOUT */}
            {checkoutStep === "checkout" && (
              <form onSubmit={handleCheckoutSubmit} style={{ display: "grid", gap: "11px" }}>
                {checkoutError && <div className="adminErrorBanner">{checkoutError}</div>}
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Full Name *
                  <input className="shopifyInput" required value={form.customerName} onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))} placeholder="Ayesha Khan" />
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                    Phone *
                    <input className="shopifyInput" required value={form.customerPhone} onChange={(e) => setForm((f) => ({ ...f, customerPhone: e.target.value }))} placeholder="0300 1234567" />
                  </label>
                  <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                    Email (optional)
                    <input className="shopifyInput" type="email" value={form.customerEmail} onChange={(e) => setForm((f) => ({ ...f, customerEmail: e.target.value }))} placeholder="you@example.com" />
                  </label>
                </div>
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Delivery Address *
                  <input className="shopifyInput" required value={form.addressLine1} onChange={(e) => setForm((f) => ({ ...f, addressLine1: e.target.value }))} placeholder="House #, Street, Area" />
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                    City *
                    <input className="shopifyInput" required value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} placeholder="Lahore" />
                  </label>
                  <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                    Postal Code
                    <input className="shopifyInput" value={form.postalCode} onChange={(e) => setForm((f) => ({ ...f, postalCode: e.target.value }))} placeholder="54000" />
                  </label>
                </div>

                <div style={{ display: "grid", gap: "6px" }}>
                  <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Payment Method</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px" }}>
                    {[
                      { id: "cod", label: "Cash on Delivery", icon: Truck },
                      { id: "bank_transfer", label: "Bank Transfer", icon: Landmark },
                      { id: "card", label: "Card", icon: CreditCard },
                    ].map((pm) => {
                      const Icon = pm.icon;
                      const active = form.paymentMethod === pm.id;
                      return (
                        <button
                          key={pm.id}
                          type="button"
                          onClick={() => setForm((f) => ({ ...f, paymentMethod: pm.id }))}
                          style={{
                            padding: "8px 6px",
                            borderRadius: "8px",
                            border: active ? "1.5px solid #2447c5" : "1px solid #e5e8f0",
                            background: active ? "#eef2ff" : "#ffffff",
                            color: active ? "#2447c5" : "#2d3444",
                            fontSize: "11.5px",
                            fontWeight: 650,
                            cursor: "pointer",
                            display: "grid",
                            placeItems: "center",
                            gap: "4px",
                          }}
                        >
                          <Icon size={14} /> {pm.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {form.paymentMethod === "bank_transfer" && (
                  <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                    Bank Transfer Reference (optional)
                    <input className="shopifyInput" value={form.paymentReference} onChange={(e) => setForm((f) => ({ ...f, paymentReference: e.target.value }))} placeholder="TID / Transfer reference" />
                  </label>
                )}

                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Order Notes
                  <input className="shopifyInput" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Delivery instructions..." />
                </label>

                <div style={{ display: "flex", gap: "8px", paddingTop: "6px" }}>
                  <button type="button" className="shopifyBtnSecondary" onClick={() => setCheckoutStep("cart")}>Back</button>
                  <button type="submit" className="shopifyBtnPrimary" disabled={submitting} style={{ flex: 1, justifyContent: "center" }}>
                    {submitting ? "Placing Order..." : `Place Order · ${money(totalMinor, currency)}`}
                  </button>
                </div>
              </form>
            )}

            {/* STEP 3: ORDER CONFIRMED */}
            {checkoutStep === "confirmed" && confirmedOrder && (
              <div style={{ display: "grid", gap: "14px", textAlign: "center", padding: "18px 8px" }}>
                <CheckCircle2 size={44} color="#2447c5" style={{ margin: "0 auto" }} />
                <div>
                  <h3 style={{ margin: 0, fontSize: "20px", color: "#11141c" }}>Thank you for your order!</h3>
                  <p style={{ margin: "6px 0 0", fontSize: "13.5px", color: "#5a6376" }}>
                    Order <strong style={{ color: "#11141c" }}>{confirmedOrder.orderNumber}</strong> has been received by {store.name}.
                  </p>
                </div>
                <div style={{ background: "#f4f6fb", borderRadius: "10px", padding: "14px", fontSize: "13px", display: "grid", gap: "6px", textAlign: "left" }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Total</span><strong>{money(confirmedOrder.totalMinor, confirmedOrder.currencyCode)}</strong></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Payment</span><strong style={{ textTransform: "uppercase" }}>{confirmedOrder.paymentMethod}</strong></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span>Status</span><strong style={{ textTransform: "capitalize" }}>{String(confirmedOrder.status || "").replaceAll("_", " ")}</strong></div>
                </div>
                <a
                  href={confirmedOrder.trackingUrl}
                  className="shopifyBtnPrimary"
                  style={{ width: "100%", justifyContent: "center", padding: "11px 16px" }}
                >
                  <MapPin size={15} /> Track Your Order Live
                </a>
                <button type="button" className="shopifyBtnSecondary" onClick={() => { setCartOpen(false); setCheckoutStep("cart"); }}>
                  Continue Shopping
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
