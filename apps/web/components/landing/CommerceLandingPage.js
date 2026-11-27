"use client";

import "../../app/landing.css";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  Menu,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch, extractApiError, setActiveTenantHeaders } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";
import { useTenant } from "../../lib/tenantContext";

const CURRENCIES = ["PKR", "USD", "AED", "GBP", "EUR", "SAR", "CAD", "AUD", "INR"];
const COUNTRIES = [
  { code: "PK", label: "Pakistan" },
  { code: "US", label: "United States" },
  { code: "AE", label: "United Arab Emirates" },
  { code: "GB", label: "United Kingdom" },
  { code: "SA", label: "Saudi Arabia" },
  { code: "CA", label: "Canada" },
  { code: "AU", label: "Australia" },
  { code: "DE", label: "Germany" },
];

function BrandMark() {
  return (
    <span className="cosLpBrandMark" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
        <rect x="4" y="4" width="7" height="7" rx="1.8" fill="currentColor" />
        <rect x="13" y="4" width="7" height="7" rx="1.8" fill="currentColor" fillOpacity="0.45" />
        <rect x="4" y="13" width="7" height="7" rx="1.8" fill="currentColor" fillOpacity="0.45" />
        <rect x="13" y="13" width="7" height="7" rx="1.8" fill="currentColor" />
      </svg>
    </span>
  );
}

function createEmptyItem() {
  return {
    id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    productId: "",
    variantId: "",
    title: "",
    sku: "",
    variantLabel: "",
    quantity: 1,
    price: "",
  };
}

export default function CommerceLandingPage() {
  const tenant = useTenant();
  const isAuthed = Boolean(tenant?.authenticated);
  const activeCurrency = tenant?.activeWorkspace?.defaultCurrency || "PKR";

  // Navigation & Auth Modal
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login"); // "login" | "mfa" | "forgot" | "reset"
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  // Catalog items (when logged in)
  const [catalogProducts, setCatalogProducts] = useState([]);

  // Direct Order Intake state
  const [orderCurrency, setOrderCurrency] = useState("PKR");
  const [custName, setCustName] = useState("");
  const [custPhone, setCustPhone] = useState("");
  const [custEmail, setCustEmail] = useState("");
  const [custCity, setCustCity] = useState("");
  const [custAddress, setCustAddress] = useState("");
  const [custCountry, setCustCountry] = useState("PK");
  const [paymentMethod, setPaymentMethod] = useState("COD");
  const [shippingFee, setShippingFee] = useState("250");
  const [discount, setDiscount] = useState("0");
  const [orderNotes, setOrderNotes] = useState("");
  const [orderItems, setOrderItems] = useState(() => [
    {
      id: "item-initial-1",
      productId: "",
      variantId: "",
      title: "",
      sku: "",
      variantLabel: "",
      quantity: 1,
      price: "",
    },
  ]);

  // Inline guest workspace setup inside Order Studio
  const [guestOrderExpand, setGuestOrderExpand] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [guestWorkspace, setGuestWorkspace] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPassword, setGuestPassword] = useState("");

  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [orderError, setOrderError] = useState("");
  const [createdOrder, setCreatedOrder] = useState(null);

  // Workspace Setup state
  const [wsOwnerName, setWsOwnerName] = useState("");
  const [wsName, setWsName] = useState("");
  const [wsStoreName, setWsStoreName] = useState("");
  const [wsCurrency, setWsCurrency] = useState("PKR");
  const [wsCountry, setWsCountry] = useState("PK");
  const [wsEmail, setWsEmail] = useState("");
  const [wsPassword, setWsPassword] = useState("");
  const [wsTimezone, setWsTimezone] = useState("UTC");
  const [wsLoading, setWsLoading] = useState(false);
  const [wsError, setWsError] = useState("");
  const [wsCreated, setWsCreated] = useState(null);

  useEffect(() => {
    if (isAuthed && activeCurrency) {
      setOrderCurrency(activeCurrency);
    }
  }, [isAuthed, activeCurrency]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("resetToken");
    if (token) {
      setResetToken(token);
      setAuthMode("reset");
      setAuthModalOpen(true);
    }
  }, []);

  useEffect(() => {
    if (!isAuthed) {
      setCatalogProducts([]);
      return;
    }
    let cancelled = false;
    apiFetch("/api/v1/catalog?limit=50", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const list = Array.isArray(data.products) ? data.products : Array.isArray(data.items) ? data.items : [];
        setCatalogProducts(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAuthed, tenant?.activeWorkspace?.id, tenant?.activeStoreId]);

  const orderTotals = useMemo(() => {
    const subtotal = orderItems.reduce((sum, item) => {
      const qty = Math.max(1, Number(item.quantity) || 1);
      const unit = Math.max(0, Number(item.price) || 0);
      return sum + qty * unit;
    }, 0);
    const ship = Math.max(0, Number(shippingFee) || 0);
    const disc = Math.max(0, Number(discount) || 0);
    const total = Math.max(0, subtotal + ship - disc);
    return { subtotal, ship, disc, total };
  }, [orderItems, shippingFee, discount]);

  function displayMoney(amount) {
    return formatTenantMoney(amount, isAuthed ? activeCurrency : orderCurrency);
  }

  function updateOrderItem(id, patch) {
    setOrderItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }

  function handleSelectCatalogProduct(itemId, productId) {
    if (!productId) {
      updateOrderItem(itemId, { productId: "", variantId: "" });
      return;
    }
    const prod = catalogProducts.find((p) => p.id === productId);
    if (!prod) return;
    const firstVariant = Array.isArray(prod.variants) && prod.variants.length > 0 ? prod.variants[0] : null;
    const priceNum =
      firstVariant?.price !== undefined
        ? Number(firstVariant.price)
        : prod.price !== undefined
          ? Number(prod.price)
          : prod.basePriceMinor
            ? Number(prod.basePriceMinor) / 100
            : 0;
    updateOrderItem(itemId, {
      productId: prod.id,
      variantId: firstVariant?.id || "",
      title: prod.title || prod.name || "Product",
      sku: firstVariant?.sku || prod.sku || "",
      variantLabel: firstVariant?.title || firstVariant?.label || "",
      price: String(priceNum),
    });
  }

  function buildOrderPayload() {
    const validItems = orderItems
      .filter((it) => it.title.trim())
      .map((it) => ({
        ...(it.productId ? { productId: it.productId } : {}),
        ...(it.variantId ? { variantId: it.variantId } : {}),
        title: it.title.trim(),
        sku: it.sku.trim(),
        variantLabel: it.variantLabel.trim(),
        quantity: Math.max(1, Number(it.quantity) || 1),
        price: Math.max(0, Number(it.price) || 0),
      }));

    if (!custName.trim() || !custCity.trim() || !custAddress.trim()) {
      throw new Error("Enter customer name, city, and shipping address.");
    }
    if (validItems.length === 0) {
      throw new Error("Add at least one item with a product name.");
    }

    return {
      sourcePlatform: "native",
      idempotencyKey: `lp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      customer: {
        name: custName.trim(),
        phone: custPhone.trim(),
        email: custEmail.trim(),
        city: custCity.trim(),
        address: custAddress.trim(),
        countryCode: custCountry,
      },
      items: validItems,
      shippingFee: Math.max(0, Number(shippingFee) || 0),
      discount: Math.max(0, Number(discount) || 0),
      paymentMethod,
      notes: orderNotes.trim(),
    };
  }

  async function handlePlaceOrder(event) {
    event.preventDefault();
    if (orderSubmitting) return;
    setOrderError("");
    setCreatedOrder(null);

    try {
      const payload = buildOrderPayload();

      if (!isAuthed) {
        if (!guestOrderExpand) {
          setGuestOrderExpand(true);
          return;
        }
        if (!guestName.trim() || !guestWorkspace.trim() || !guestEmail.trim() || guestPassword.length < 10) {
          throw new Error("Complete your name, workspace name, email, and password (min 10 characters).");
        }
        setOrderSubmitting(true);

        setActiveTenantHeaders({ workspaceId: "", storeId: "" });
        const regRes = await apiFetch("/api/v1/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: guestName.trim(),
            workspaceName: guestWorkspace.trim(),
            storeName: `${guestWorkspace.trim()} Store`,
            currencyCode: orderCurrency,
            countryCode: custCountry,
            email: guestEmail.trim(),
            password: guestPassword,
          }),
        });
        const regData = await regRes.json().catch(() => ({}));
        if (!regRes.ok) {
          throw new Error(extractApiError(regData, "Could not create workspace. Sign in if this email already exists."));
        }

        const newWsId = regData?.workspace?.id || "";
        const newStoreId = regData?.store?.id || "";
        const ordRes = await fetch("/api/v1/orders", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(newWsId ? { "X-Workspace-Id": newWsId } : {}),
            ...(newStoreId ? { "X-Store-Id": newStoreId } : {}),
          },
          body: JSON.stringify({
            ...payload,
            ...(newStoreId ? { storeId: newStoreId } : {}),
          }),
        });
        const ordData = await ordRes.json().catch(() => ({}));
        if (!ordRes.ok) {
          throw new Error(extractApiError(ordData, "Workspace created, but order creation failed."));
        }

        setCreatedOrder({
          orderRef: ordData.orderRef || ordData.order?.orderNumber || "Created",
          total: orderTotals.total,
          currency: orderCurrency,
          workspaceName: regData?.workspace?.name || guestWorkspace.trim(),
        });
        await tenant?.refreshContext?.();
        return;
      }

      setOrderSubmitting(true);
      const activeStore =
        tenant?.activeStoreId && tenant.activeStoreId !== "all" ? tenant.activeStoreId : undefined;
      const ordRes = await apiFetch("/api/v1/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          ...(activeStore ? { storeId: activeStore } : {}),
        }),
      });
      const ordData = await ordRes.json().catch(() => ({}));
      if (!ordRes.ok) {
        throw new Error(extractApiError(ordData, "Failed to create order."));
      }

      setCreatedOrder({
        orderRef: ordData.orderRef || ordData.order?.orderNumber || "Created",
        total: orderTotals.total,
        currency: activeCurrency,
        workspaceName: tenant?.activeWorkspace?.name || "Active Workspace",
      });
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : "Unable to create order.");
    } finally {
      setOrderSubmitting(false);
    }
  }

  async function handleWorkspaceSubmit(event) {
    event.preventDefault();
    if (wsLoading) return;
    setWsError("");
    setWsCreated(null);
    setWsLoading(true);

    try {
      if (isAuthed) {
        const res = await apiFetch("/api/v1/workspaces", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: wsName.trim(),
            storeName: wsStoreName.trim() || undefined,
            defaultCurrency: wsCurrency,
            countryCode: wsCountry,
            timezone: wsTimezone || "UTC",
            activate: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(extractApiError(data, "Unable to create workspace."));
        }
        const createdWs = data.workspace || data;
        setWsCreated({
          id: createdWs?.id || "",
          name: createdWs?.name || wsName.trim(),
          currency: createdWs?.defaultCurrency || wsCurrency,
        });
        setWsName("");
        setWsStoreName("");
        await tenant?.refreshContext?.();
        return;
      }

      setActiveTenantHeaders({ workspaceId: "", storeId: "" });
      const res = await apiFetch("/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: wsOwnerName.trim(),
          workspaceName: wsName.trim(),
          storeName: wsStoreName.trim() || undefined,
          currencyCode: wsCurrency,
          countryCode: wsCountry,
          email: wsEmail.trim(),
          password: wsPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractApiError(data, "Unable to create workspace."));
      }
      window.location.href = "/workspace";
    } catch (err) {
      setWsError(err instanceof Error ? err.message : "Workspace creation failed.");
    } finally {
      setWsLoading(false);
    }
  }

  async function handleAuthModalSubmit(event) {
    event.preventDefault();
    if (authLoading) return;
    setAuthError("");
    setAuthNotice("");
    setAuthLoading(true);

    try {
      if (authMode === "mfa") {
        setActiveTenantHeaders({ workspaceId: "", storeId: "" });
        const res = await apiFetch("/api/v1/auth/2fa/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ challengeToken, code: totpCode.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(extractApiError(data, "Invalid authenticator or recovery code."));
        }
        window.location.href = "/workspace";
        return;
      }

      if (authMode === "forgot") {
        const res = await apiFetch("/api/v1/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: authEmail.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(extractApiError(data, "Unable to send reset link."));
        }
        setAuthNotice(
          data.message || "If an account exists for this email, password reset instructions have been sent.",
        );
        return;
      }

      if (authMode === "reset") {
        const res = await apiFetch("/api/v1/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: resetToken.trim(), newPassword }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(extractApiError(data, "Password reset failed."));
        }
        setAuthNotice(data.message || "Password updated. You can now sign in.");
        setNewPassword("");
        setResetToken("");
        if (typeof window !== "undefined") {
          window.history.replaceState({}, "", window.location.pathname);
        }
        setAuthMode("login");
        return;
      }

      setActiveTenantHeaders({ workspaceId: "", storeId: "" });
      const res = await apiFetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail.trim(), password: authPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(extractApiError(data, "Invalid email or password."));
      }
      if (data.requires2fa && data.challengeToken) {
        setChallengeToken(data.challengeToken);
        setTotpCode("");
        setAuthPassword("");
        setAuthMode("mfa");
        return;
      }
      window.location.href = "/workspace";
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication error.");
      if (authMode === "login") setAuthPassword("");
    } finally {
      setAuthLoading(false);
    }
  }

  return (
    <div className="cosLpRoot">
      {tenant?.apiOffline && (
        <div
          style={{
            background: "#fef2f2",
            borderBottom: "1px solid #fecaca",
            color: "#991b1b",
            fontSize: "13px",
            padding: "9px 16px",
            textAlign: "center",
          }}
        >
          Backend API server is currently unreachable on port 4000. Start the API (`npm run dev:api` or `npm run start --workspace=@commerce-os/api`) to sign in or create workspaces.
        </div>
      )}
      {/* ==================== TOP BAR ==================== */}
      <header className="cosLpNavWrap">
        <div className="cosLpContainer cosLpNav">
          <div className="cosLpNavLeft">
            <Link href="/" className="cosLpBrand">
              <BrandMark />
              <span className="cosLpBrandName">CommerceOS</span>
            </Link>

            <nav className="cosLpNavLinks" aria-label="Primary">
              <a href="#platform">Product</a>
              <a href="#create-order">Create order</a>
              <a href="#create-workspace">Workspace</a>
            </nav>
          </div>

          <div className="cosLpNavActions">
            {isAuthed ? (
              <>
                <span className="cosLpWorkspacePill">
                  {tenant.activeWorkspace?.name || "Workspace"}
                </span>
                <Link href="/workspace" className="cosLpBtnBrand">
                  Open workspace <ArrowRight size={14} />
                </Link>
              </>
            ) : (
              <>
                <Link href="/login" className="cosLpBtnGhost">
                  Log in
                </Link>
                <Link href="/signup" className="cosLpBtnBrand">
                  Start workspace <ArrowRight size={14} />
                </Link>
              </>
            )}

            <button
              type="button"
              className="cosLpMenuBtn"
              aria-label="Toggle Menu"
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={17} /> : <Menu size={17} />}
            </button>
          </div>
        </div>

        <div className={`cosLpMobileMenu ${mobileMenuOpen ? "cosLpMobileMenuOpen" : ""}`}>
          <a href="#platform" onClick={() => setMobileMenuOpen(false)}>Product</a>
          <a href="#create-order" onClick={() => setMobileMenuOpen(false)}>Create order</a>
          <a href="#create-workspace" onClick={() => setMobileMenuOpen(false)}>Workspace</a>
          {isAuthed ? (
            <Link href="/workspace" onClick={() => setMobileMenuOpen(false)}>
              Open workspace
            </Link>
          ) : (
            <>
              <Link href="/login" onClick={() => setMobileMenuOpen(false)}>Log in</Link>
              <Link href="/signup" onClick={() => setMobileMenuOpen(false)}>Create workspace</Link>
            </>
          )}
        </div>
      </header>

      {/* ==================== ASYMMETRIC HERO ==================== */}
      <section className="cosLpHero">
        <div className="cosLpContainer cosLpHeroGrid">
          <div>
            <span className="cosLpHeroTag">CommerceOS Platform</span>
            <h1 className="cosLpHeroTitle">
              Run orders, inventory, and finance from one system.
            </h1>
            <p className="cosLpHeroSub">
              A standalone multi-tenant ERP built for real retail and D2C operations. Take orders,
              lock stock across warehouses, book couriers, and close your books without spreadsheets.
            </p>
            <div className="cosLpHeroCtas">
              {isAuthed ? (
                <Link href="/workspace" className="cosLpBtnBrand cosLpBtnLg">
                  Open workspace <ArrowRight size={15} />
                </Link>
              ) : (
                <a href="#create-workspace" className="cosLpBtnBrand cosLpBtnLg">
                  Create workspace <ArrowRight size={15} />
                </a>
              )}
              <a href="#create-order" className="cosLpBtnOutline cosLpBtnLg">
                Create an order
              </a>
            </div>

            <div className="cosLpStatBar">
              <div className="cosLpStatCell">
                <strong>60 tables</strong>
                <span>Row-level tenant isolation</span>
              </div>
              <div className="cosLpStatCell">
                <strong>11 reports</strong>
                <span>Multi-currency P&amp;L suite</span>
              </div>
              <div className="cosLpStatCell">
                <strong>PostEx + Manual</strong>
                <span>Automated courier sync</span>
              </div>
            </div>
          </div>

          {/* Right Product Stack Card — Clean Figma UI Component */}
          <div className="cosLpHeroBoard" aria-label="Order queue overview">
            <div className="cosLpHeroBoardInner">
              <div className="cosLpBoardHeader">
                <strong>Live fulfillment queue</strong>
                <span className="cosLpBoardMeta">Main Warehouse · Real-time</span>
              </div>

              <div className="cosLpBoardStack">
                <div className="cosLpOrderCardRow">
                  <div>
                    <div className="cosLpOrderRowTitle">
                      ORD-1048 <span className="cosLpTagBlue">PostEx Booked</span>
                    </div>
                    <div className="cosLpOrderRowSub">Lahore · 2 units · Stock reserved</div>
                  </div>
                  <div className="cosLpOrderRowRight">
                    <b>Rs. 9,450</b>
                    <span className="cosLpBoardMeta">COD</span>
                  </div>
                </div>

                <div className="cosLpOrderCardRow">
                  <div>
                    <div className="cosLpOrderRowTitle">
                      ORD-1047 <span className="cosLpTagNeutral">Delivered</span>
                    </div>
                    <div className="cosLpOrderRowSub">Karachi · COGS snapshot posted</div>
                  </div>
                  <div className="cosLpOrderRowRight">
                    <b>Rs. 6,200</b>
                    <span className="cosLpBoardMeta">Settled</span>
                  </div>
                </div>

                <div className="cosLpOrderCardRow">
                  <div>
                    <div className="cosLpOrderRowTitle">
                      ORD-1046 <span className="cosLpTagNeutral">Confirmed</span>
                    </div>
                    <div className="cosLpOrderRowSub">Islamabad · 3 units · Ready to pack</div>
                  </div>
                  <div className="cosLpOrderRowRight">
                    <b>Rs. 14,800</b>
                    <span className="cosLpBoardMeta">Bank Transfer</span>
                  </div>
                </div>
              </div>

              <div className="cosLpBoardFoot">
                <span>Atomic inventory locking active</span>
                <a href="#create-order">
                  New order <ArrowRight size={13} />
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== ASYMMETRIC PRODUCT BENTO ==================== */}
      <section id="platform" className="cosLpSection">
        <div className="cosLpContainer">
          <div className="cosLpHeadRow">
            <div className="cosLpHeadCopy">
              <h2 className="cosLpSectionTitle">Every operational workflow, connected.</h2>
              <p className="cosLpSectionDesc">
                Orders, inventory, couriers, returns, and accounting share a single PostgreSQL ledger.
              </p>
            </div>
            <a href="#create-workspace" className="cosLpBtnOutline">
              Launch workspace <ArrowRight size={14} />
            </a>
          </div>

          <div className="cosLpBentoTop">
            <article className="cosLpBentoCard">
              <div>
                <h3>Order lifecycle &amp; concurrency-safe stock</h3>
                <p>
                  Reserve stock with row-level locks on confirmation, prevent overselling under
                  parallel checkouts, and automatically release stock if an undelivered order cancels.
                </p>
              </div>
              <div className="cosLpDiagramBox">
                <div className="cosLpFlowTrack">
                  <div className="cosLpFlowStep">
                    <strong>1. Draft</strong>
                    <span>Intake</span>
                  </div>
                  <div className="cosLpFlowStep cosLpFlowStepActive">
                    <strong>2. Reserved</strong>
                    <span>FOR UPDATE</span>
                  </div>
                  <div className="cosLpFlowStep">
                    <strong>3. Booked</strong>
                    <span>AWB issued</span>
                  </div>
                  <div className="cosLpFlowStep">
                    <strong>4. Delivered</strong>
                    <span>COGS locked</span>
                  </div>
                </div>
                <div className="cosLpMiniLine">
                  <span>SKU-LIN-01 · Main Warehouse</span>
                  <b>On hand: 14 · Reserved: 2</b>
                </div>
              </div>
            </article>

            <article className="cosLpBentoCard">
              <div>
                <h3>Multi-store &amp; multi-currency</h3>
                <p>
                  Operate multiple brands and regional stores inside one account with minor-unit
                  currency math and isolated store permissions.
                </p>
              </div>
              <div className="cosLpDiagramBox">
                <div className="cosLpMiniLine">
                  <span>Flagship Store · PK</span>
                  <b>PKR</b>
                </div>
                <div className="cosLpMiniLine">
                  <span>GCC Direct · AE</span>
                  <b>AED</b>
                </div>
                <div className="cosLpMiniLine">
                  <span>International · US</span>
                  <b>USD</b>
                </div>
              </div>
            </article>
          </div>

          <div className="cosLpBentoBottom">
            <article className="cosLpBentoCard">
              <div>
                <h3>Couriers, COD &amp; returns</h3>
                <p>
                  Verify COD risk before shipping, book PostEx or manual AWBs, capture scan events,
                  and inspect returns as restockable or damaged.
                </p>
              </div>
              <div className="cosLpDiagramBox">
                <div className="cosLpMiniLine">
                  <span>PostEx Tracking Sweep</span>
                  <span className="cosLpTagBlue">Every 15m</span>
                </div>
                <div className="cosLpMiniLine">
                  <span>RMA QC &amp; Exchanges</span>
                  <b>Refund capped</b>
                </div>
              </div>
            </article>

            <article className="cosLpBentoCard">
              <div>
                <h3>Finance &amp; reconciliation</h3>
                <p>
                  Paired internal account transfers, courier settlement batches with double-post
                  protection, supplier bills, and 11 live reports.
                </p>
              </div>
              <div className="cosLpDiagramBox">
                <div className="cosLpMiniLine">
                  <span>Settlement Batch #SB-109</span>
                  <b>Reconciled</b>
                </div>
                <div className="cosLpMiniLine">
                  <span>Transfer Group Sync</span>
                  <b>Double-entry</b>
                </div>
              </div>
            </article>

            <article className="cosLpBentoCard">
              <div>
                <h3>Security &amp; team RBAC</h3>
                <p>
                  Enforced TOTP two-factor authentication, custom colon-scoped roles, scoped API
                  keys, and database-enforced tenant isolation.
                </p>
              </div>
              <div className="cosLpDiagramBox">
                <div className="cosLpMiniLine">
                  <span>PostgreSQL FORCE RLS</span>
                  <b>60 / 60 tables</b>
                </div>
                <div className="cosLpMiniLine">
                  <span>2FA + Recovery Codes</span>
                  <b>Enforced</b>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* ==================== DIRECT ORDER CREATION ==================== */}
      <section id="create-order" className="cosLpSection cosLpSectionWhite">
        <div className="cosLpContainer">
          <div className="cosLpHeadRow">
            <div className="cosLpHeadCopy">
              <h2 className="cosLpSectionTitle">Create an order</h2>
              <p className="cosLpSectionDesc">
                {isAuthed
                  ? `Connected to ${tenant.activeWorkspace?.name || "your workspace"}. Orders created here are saved straight to your live Orders table.`
                  : "Enter customer and item details below. You can create a workspace inline and save your first order in one step."}
              </p>
            </div>
          </div>

          <form className="cosLpOrderGrid" onSubmit={handlePlaceOrder}>
            <div className="cosLpPanel">
              <div className="cosLpPanelHead">
                <h3>Customer &amp; delivery</h3>
                {!isAuthed && (
                  <select
                    aria-label="Currency"
                    className="cosLpSelect"
                    style={{ width: "auto", height: 32, fontSize: 12.5 }}
                    value={orderCurrency}
                    onChange={(e) => setOrderCurrency(e.target.value)}
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="cosLpFieldGrid">
                <label className="cosLpLabel">
                  Customer name *
                  <input
                    className="cosLpInput"
                    type="text"
                    required
                    placeholder="Full name"
                    value={custName}
                    onChange={(e) => setCustName(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel">
                  Phone
                  <input
                    className="cosLpInput"
                    type="tel"
                    placeholder="+92 300 0000000"
                    value={custPhone}
                    onChange={(e) => setCustPhone(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel">
                  Email (optional)
                  <input
                    className="cosLpInput"
                    type="email"
                    placeholder="customer@example.com"
                    value={custEmail}
                    onChange={(e) => setCustEmail(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel">
                  City *
                  <input
                    className="cosLpInput"
                    type="text"
                    required
                    placeholder="Lahore, Karachi, Dubai..."
                    value={custCity}
                    onChange={(e) => setCustCity(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel cosLpFieldFull">
                  Shipping address *
                  <input
                    className="cosLpInput"
                    type="text"
                    required
                    placeholder="Street address, apartment, or sector"
                    value={custAddress}
                    onChange={(e) => setCustAddress(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel">
                  Country
                  <select
                    className="cosLpSelect"
                    value={custCountry}
                    onChange={(e) => setCustCountry(e.target.value)}
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </label>

                <label className="cosLpLabel">
                  Payment method
                  <select
                    className="cosLpSelect"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                  >
                    <option value="COD">Cash on Delivery (COD)</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Card">Card / Prepaid</option>
                  </select>
                </label>
              </div>

              <div className="cosLpPanelHead">
                <h3>Line items</h3>
                <button
                  type="button"
                  className="cosLpBtnOutline"
                  style={{ padding: "6px 11px", fontSize: 12.5 }}
                  onClick={() => setOrderItems((prev) => [...prev, createEmptyItem()])}
                >
                  <Plus size={14} /> Add item
                </button>
              </div>

              {orderItems.map((item) => (
                <div key={item.id} className="cosLpItemRow">
                  <label className="cosLpLabel">
                    Product *
                    {isAuthed && catalogProducts.length > 0 ? (
                      <div style={{ display: "grid", gap: 6 }}>
                        <select
                          className="cosLpSelect"
                          value={item.productId}
                          onChange={(e) => handleSelectCatalogProduct(item.id, e.target.value)}
                        >
                          <option value="">Custom item...</option>
                          {catalogProducts.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title || p.name} {p.sku ? `(${p.sku})` : ""}
                            </option>
                          ))}
                        </select>
                        <input
                          className="cosLpInput"
                          type="text"
                          required
                          placeholder="Item name"
                          value={item.title}
                          onChange={(e) => updateOrderItem(item.id, { title: e.target.value })}
                        />
                      </div>
                    ) : (
                      <input
                        className="cosLpInput"
                        type="text"
                        required
                        placeholder="Item name"
                        value={item.title}
                        onChange={(e) => updateOrderItem(item.id, { title: e.target.value })}
                      />
                    )}
                  </label>

                  <label className="cosLpLabel">
                    Variant / SKU
                    <input
                      className="cosLpInput"
                      type="text"
                      placeholder="Size / Color"
                      value={item.variantLabel}
                      onChange={(e) => updateOrderItem(item.id, { variantLabel: e.target.value })}
                    />
                  </label>

                  <label className="cosLpLabel">
                    Qty
                    <input
                      className="cosLpInput"
                      type="number"
                      min={1}
                      max={1000}
                      value={item.quantity}
                      onChange={(e) => updateOrderItem(item.id, { quantity: e.target.value })}
                    />
                  </label>

                  <label className="cosLpLabel">
                    Price
                    <input
                      className="cosLpInput"
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="0.00"
                      value={item.price}
                      onChange={(e) => updateOrderItem(item.id, { price: e.target.value })}
                    />
                  </label>

                  <button
                    type="button"
                    className="cosLpRemoveBtn"
                    title="Remove item"
                    disabled={orderItems.length <= 1}
                    onClick={() =>
                      setOrderItems((prev) => prev.filter((row) => row.id !== item.id))
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}

              <div className="cosLpFieldGrid" style={{ marginTop: 18, marginBottom: 0 }}>
                <label className="cosLpLabel">
                  Shipping fee
                  <input
                    className="cosLpInput"
                    type="number"
                    min={0}
                    step="0.01"
                    value={shippingFee}
                    onChange={(e) => setShippingFee(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel">
                  Discount
                  <input
                    className="cosLpInput"
                    type="number"
                    min={0}
                    step="0.01"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                  />
                </label>

                <label className="cosLpLabel cosLpFieldFull">
                  Notes
                  <input
                    className="cosLpInput"
                    type="text"
                    placeholder="Optional delivery instructions"
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                  />
                </label>
              </div>
            </div>

            {/* Clean Figma Summary Panel */}
            <aside className="cosLpSummaryCard">
              <div className="cosLpPanelHead">
                <h3>Summary</h3>
                <span className="cosLpTagBlue">{paymentMethod}</span>
              </div>

              <div className="cosLpSummaryRow">
                <span>Items ({orderItems.reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0)})</span>
                <span>{displayMoney(orderTotals.subtotal)}</span>
              </div>
              <div className="cosLpSummaryRow">
                <span>Shipping</span>
                <span>{displayMoney(orderTotals.ship)}</span>
              </div>
              {orderTotals.disc > 0 && (
                <div className="cosLpSummaryRow">
                  <span>Discount</span>
                  <span>−{displayMoney(orderTotals.disc)}</span>
                </div>
              )}

              <div className="cosLpSummaryTotal">
                <span>Total</span>
                <strong>{displayMoney(orderTotals.total)}</strong>
              </div>

              {!isAuthed && guestOrderExpand && (
                <div className="cosLpGuestBox">
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--brand)" }}>
                    Create workspace to save this order
                  </div>
                  <input
                    className="cosLpInput"
                    type="text"
                    required
                    placeholder="Your name *"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                  />
                  <input
                    className="cosLpInput"
                    type="text"
                    required
                    placeholder="Workspace name *"
                    value={guestWorkspace}
                    onChange={(e) => setGuestWorkspace(e.target.value)}
                  />
                  <input
                    className="cosLpInput"
                    type="email"
                    required
                    placeholder="Work email *"
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                  />
                  <input
                    className="cosLpInput"
                    type="password"
                    required
                    minLength={10}
                    placeholder="Password (min 10 chars) *"
                    value={guestPassword}
                    onChange={(e) => setGuestPassword(e.target.value)}
                  />
                </div>
              )}

              {orderError && <div className="cosLpError">{orderError}</div>}

              {createdOrder ? (
                <div className="cosLpSuccess">
                  <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 600, marginBottom: 4 }}>
                    <CheckCircle2 size={16} /> Order {createdOrder.orderRef} saved
                  </div>
                  <p style={{ margin: "0 0 12px", fontSize: 13 }}>
                    Created in <b>{createdOrder.workspaceName}</b> ({formatTenantMoney(createdOrder.total, createdOrder.currency)}).
                  </p>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Link href="/orders" className="cosLpBtnBrand" style={{ padding: "8px 13px", fontSize: 12.5 }}>
                      View in Orders <ArrowRight size={13} />
                    </Link>
                    <button
                      type="button"
                      className="cosLpBtnOutline"
                      style={{ padding: "8px 13px", fontSize: 12.5 }}
                      onClick={() => {
                        setCreatedOrder(null);
                        setCustName("");
                        setCustPhone("");
                        setCustAddress("");
                        setOrderNotes("");
                      }}
                    >
                      New order
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "grid", gap: 10, marginTop: 20 }}>
                  <button
                    type="submit"
                    className="cosLpBtnBrand cosLpBtnLg"
                    style={{ width: "100%" }}
                    disabled={orderSubmitting}
                  >
                    {orderSubmitting
                      ? "Saving order..."
                      : isAuthed
                        ? "Place order"
                        : guestOrderExpand
                          ? "Create workspace & place order"
                          : "Continue to place order"}
                    <ArrowRight size={15} />
                  </button>

                  {!isAuthed && (
                    <button
                      type="button"
                      className="cosLpBtnOutline"
                      style={{ width: "100%" }}
                      onClick={() => {
                        setAuthMode("login");
                        setAuthModalOpen(true);
                      }}
                    >
                      Log in to existing workspace
                    </button>
                  )}
                </div>
              )}
            </aside>
          </form>
        </div>
      </section>

      {/* ==================== 2-PANE WORKSPACE SETUP ==================== */}
      <section id="create-workspace" className="cosLpSection">
        <div className="cosLpContainer">
          <div className="cosLpWorkspaceShell">
            <div className="cosLpWorkspaceInfo">
              <div>
                <h2 className="cosLpSectionTitle" style={{ fontSize: 30 }}>
                  {isAuthed ? "Add another workspace" : "Create your workspace"}
                </h2>
                <p className="cosLpSectionDesc">
                  {isAuthed
                    ? "Provision a separate brand workspace under your login with its own base currency and primary store."
                    : "Launch a fresh CommerceOS workspace with its store, warehouse, and accounts ready immediately."}
                </p>

                <ol className="cosLpStepList">
                  <li>
                    <span className="cosLpStepNum">1</span>
                    <div>
                      <b>Store &amp; warehouse initialized</b>
                      <span>Primary store and default inventory location are provisioned automatically.</span>
                    </div>
                  </li>
                  <li>
                    <span className="cosLpStepNum">2</span>
                    <div>
                      <b>Finance &amp; RBAC configured</b>
                      <span>Base currency cashbook, courier settlement ledger, and 6 team roles ready.</span>
                    </div>
                  </li>
                  <li>
                    <span className="cosLpStepNum">3</span>
                    <div>
                      <b>Isolated tenant boundary</b>
                      <span>Protected by PostgreSQL row-level security and optional TOTP 2FA.</span>
                    </div>
                  </li>
                </ol>
              </div>

              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                Workspace URL opens at <code style={{ color: "var(--ink)", fontWeight: 600 }}>/workspace</code>
              </div>
            </div>

            <div className="cosLpWorkspaceFormWrap">
              <form onSubmit={handleWorkspaceSubmit} style={{ display: "grid", gap: 14 }}>
                {!isAuthed && (
                  <label className="cosLpLabel">
                    Your name *
                    <input
                      className="cosLpInput"
                      type="text"
                      required
                      minLength={2}
                      placeholder="Full name"
                      value={wsOwnerName}
                      onChange={(e) => setWsOwnerName(e.target.value)}
                    />
                  </label>
                )}

                <div className="cosLpFieldGrid" style={{ marginBottom: 0 }}>
                  <label className="cosLpLabel">
                    Workspace name *
                    <input
                      className="cosLpInput"
                      type="text"
                      required
                      minLength={2}
                      placeholder="Company or brand name"
                      value={wsName}
                      onChange={(e) => setWsName(e.target.value)}
                    />
                  </label>

                  <label className="cosLpLabel">
                    Store name (optional)
                    <input
                      className="cosLpInput"
                      type="text"
                      placeholder="Primary store"
                      value={wsStoreName}
                      onChange={(e) => setWsStoreName(e.target.value)}
                    />
                  </label>

                  <label className="cosLpLabel">
                    Base currency
                    <select
                      className="cosLpSelect"
                      value={wsCurrency}
                      onChange={(e) => setWsCurrency(e.target.value)}
                    >
                      {CURRENCIES.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>

                  <label className="cosLpLabel">
                    Country
                    <select
                      className="cosLpSelect"
                      value={wsCountry}
                      onChange={(e) => setWsCountry(e.target.value)}
                    >
                      {COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>{c.label}</option>
                      ))}
                    </select>
                  </label>

                  {isAuthed && (
                    <label className="cosLpLabel cosLpFieldFull">
                      Timezone
                      <input
                        className="cosLpInput"
                        type="text"
                        value={wsTimezone}
                        onChange={(e) => setWsTimezone(e.target.value)}
                        placeholder="UTC"
                      />
                    </label>
                  )}
                </div>

                {!isAuthed && (
                  <>
                    <label className="cosLpLabel">
                      Work email *
                      <input
                        className="cosLpInput"
                        type="email"
                        required
                        placeholder="you@company.com"
                        value={wsEmail}
                        onChange={(e) => setWsEmail(e.target.value)}
                      />
                    </label>

                    <label className="cosLpLabel">
                      Password (min 10 characters) *
                      <input
                        className="cosLpInput"
                        type="password"
                        required
                        minLength={10}
                        placeholder="Enter a strong password"
                        value={wsPassword}
                        onChange={(e) => setWsPassword(e.target.value)}
                      />
                    </label>
                  </>
                )}

                {wsError && <div className="cosLpError">{wsError}</div>}

                {wsCreated && (
                  <div className="cosLpSuccess">
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>
                      Workspace &ldquo;{wsCreated.name}&rdquo; ({wsCreated.currency}) created.
                    </div>
                    <button
                      type="button"
                      className="cosLpBtnBrand"
                      style={{ padding: "8px 13px", fontSize: 12.5 }}
                      onClick={async () => {
                        if (wsCreated.id && tenant?.switchWorkspace) {
                          await tenant.switchWorkspace(wsCreated.id, { redirectTo: "/workspace" });
                          return;
                        }
                        window.location.href = "/workspace";
                      }}
                    >
                      Open workspace <ArrowRight size={13} />
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  className="cosLpBtnInk cosLpBtnLg"
                  style={{ width: "100%", marginTop: 4 }}
                  disabled={wsLoading}
                >
                  {wsLoading
                    ? "Creating workspace..."
                    : isAuthed
                      ? "Create workspace"
                      : "Create workspace & open dashboard"}
                  <ArrowRight size={15} />
                </button>

                {!isAuthed && (
                  <p style={{ textAlign: "center", fontSize: 13, color: "var(--muted)", margin: "2px 0 0" }}>
                    Already have an account?{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode("login");
                        setAuthModalOpen(true);
                      }}
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--brand)",
                        fontWeight: 600,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      Log in
                    </button>
                  </p>
                )}
              </form>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== CLEAN FOOTER ==================== */}
      <footer className="cosLpFooter">
        <div className="cosLpContainer">
          <div className="cosLpFooterRow">
            <Link href="/" className="cosLpBrand">
              <BrandMark />
              <span className="cosLpBrandName">CommerceOS</span>
            </Link>

            <div className="cosLpFooterLinks">
              <a href="#platform">Product</a>
              <a href="#create-order">Create order</a>
              <a href="#create-workspace">Workspace</a>
              <Link href="/workspace">Dashboard</Link>
              <Link href="/orders">Orders</Link>
              <Link href="/finances">Finances</Link>
              <Link href="/analytics">Analytics</Link>
            </div>
          </div>

          <div className="cosLpFooterNote">
            <span>© {new Date().getFullYear()} CommerceOS</span>
            <span>Multi-Tenant E-Commerce &amp; ERP</span>
          </div>
        </div>
      </footer>

      {/* ==================== AUTH MODAL (SIGN IN / 2FA / PASSWORD RESET) ==================== */}
      {authModalOpen && (
        <div
          className="cosLpModalBackdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Sign in to CommerceOS"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAuthModalOpen(false);
          }}
        >
          <div className="cosLpModalCard">
            <button
              type="button"
              className="cosLpModalClose"
              aria-label="Close dialog"
              onClick={() => setAuthModalOpen(false)}
            >
              <X size={16} />
            </button>

            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 20 }}>
              <BrandMark />
              <h2 style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em", margin: 0 }}>
                {authMode === "mfa"
                  ? "Two-factor verification"
                  : authMode === "forgot"
                    ? "Reset password"
                    : authMode === "reset"
                      ? "Choose new password"
                      : "Log in to CommerceOS"}
              </h2>
            </div>

            <form onSubmit={handleAuthModalSubmit} style={{ display: "grid", gap: 14 }}>
              {authMode === "login" && (
                <>
                  <label className="cosLpLabel">
                    Work email
                    <input
                      autoFocus
                      className="cosLpInput"
                      type="email"
                      required
                      placeholder="you@company.com"
                      value={authEmail}
                      onChange={(e) => setAuthEmail(e.target.value)}
                    />
                  </label>
                  <label className="cosLpLabel">
                    Password
                    <input
                      className="cosLpInput"
                      type="password"
                      required
                      placeholder="Enter your password"
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                    />
                  </label>
                </>
              )}

              {authMode === "mfa" && (
                <label className="cosLpLabel">
                  Authenticator or recovery code
                  <input
                    autoFocus
                    className="cosLpInput"
                    type="text"
                    required
                    autoComplete="one-time-code"
                    placeholder="123456 or XXXXX-XXXXX"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                  />
                </label>
              )}

              {authMode === "forgot" && (
                <label className="cosLpLabel">
                  Work email
                  <input
                    autoFocus
                    className="cosLpInput"
                    type="email"
                    required
                    placeholder="you@company.com"
                    value={authEmail}
                    onChange={(e) => setAuthEmail(e.target.value)}
                  />
                </label>
              )}

              {authMode === "reset" && (
                <>
                  <label className="cosLpLabel">
                    Reset token
                    <input
                      className="cosLpInput"
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                    />
                  </label>
                  <label className="cosLpLabel">
                    New password (min 10 characters)
                    <input
                      autoFocus
                      className="cosLpInput"
                      type="password"
                      required
                      minLength={10}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </label>
                </>
              )}

              {authNotice && <div className="cosLpSuccess" style={{ marginTop: 0 }}>{authNotice}</div>}
              {authError && <div className="cosLpError" style={{ marginTop: 0 }}>{authError}</div>}

              <button
                type="submit"
                className="cosLpBtnBrand cosLpBtnLg"
                style={{ width: "100%" }}
                disabled={authLoading}
              >
                {authLoading
                  ? "Please wait..."
                  : authMode === "mfa"
                    ? "Verify & continue"
                    : authMode === "forgot"
                      ? "Send reset link"
                      : authMode === "reset"
                        ? "Update password"
                        : "Log in"}
              </button>

              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginTop: 2 }}>
                {authMode === "login" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode("forgot");
                        setAuthError("");
                        setAuthNotice("");
                      }}
                      style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", padding: 0 }}
                    >
                      Forgot password?
                    </button>
                    <a
                      href="#create-workspace"
                      onClick={() => setAuthModalOpen(false)}
                      style={{ color: "var(--brand)", fontWeight: 600, textDecoration: "none" }}
                    >
                      Create workspace →
                    </a>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("login");
                      setChallengeToken("");
                      setTotpCode("");
                      setAuthError("");
                      setAuthNotice("");
                    }}
                    style={{ background: "none", border: "none", color: "var(--muted)", cursor: "pointer", padding: 0 }}
                  >
                    ← Back to log in
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
