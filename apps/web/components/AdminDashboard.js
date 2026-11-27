"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, BarChart3, Boxes, Calculator, Check, ChevronDown, ChevronRight, ExternalLink, Globe, Landmark, LayoutDashboard, LogOut, Menu,
  Package, Phone, Plug, Plus, RotateCcw, Search, Settings, ShoppingBag, Sparkles, Store, Tags, Truck, Users, X
} from "lucide-react";
import { hasPermission } from "@commerce-os/shared";
import {
  categories as fallbackCategoryNames, categoryDetails, categoryToSlug, normalizeCategory,
  DEFAULT_KURTI_BOTTOM_OPTIONS, DEFAULT_COORD_BOTTOM_OPTIONS, DEFAULT_SUIT_3PC_OPTIONS
} from "../data/store";
import { detectColorsFromText, getColorHex } from "../data/variantOptions";
import FinanceWorkspace from "./FinanceWorkspace";
import EventsWorkspace from "./EventsWorkspace";
import DashboardWorkspace from "./DashboardWorkspace";
import PluginsWorkspace from "./PluginsWorkspace";
import ArticlePriceCalculator from "./ArticlePriceCalculator";
import CommandPalette from "./shell/CommandPalette";
import NotificationsAndSecurityDrawer from "./shell/NotificationsAndSecurityDrawer";
import SettingsWorkspace from "./settings/SettingsWorkspace";
import IntegrationsWorkspace from "./IntegrationsWorkspace";
import CustomersCrmWorkspace from "./crm/CustomersCrmWorkspace";
import CodConfirmationWorkspace from "./orders/CodConfirmationWorkspace";
import ReturnsRmaWorkspace from "./orders/ReturnsRmaWorkspace";
import OrdersWorkspace, { cleanUserNote, formatOrderStatus, formatPaymentStatus } from "./orders/OrdersWorkspace";
import ProductsWorkspace, { ProductEditorModal } from "./catalog/ProductsWorkspace";
import CategoriesWorkspace from "./catalog/CategoriesWorkspace";
import InventoryWorkspace from "./inventory/InventoryWorkspace";
import ShippingHubWorkspace from "./shipping/ShippingHubWorkspace";
import { CourierOperationsPanel, CouriersPanel } from "./shipping/CourierWorkspace";
import AnalyticsSuiteWorkspace from "./analytics/AnalyticsSuiteWorkspace";
import AdminLoadingShell from "./AdminLoadingShell";
import AdminLogin from "./AdminLogin";
import { ConfirmModal } from "./shared/AdminSharedUi";
import { apiFetch, extractApiError, setActiveTenantHeaders } from "../lib/apiClient";
import { getCurrencySymbol } from "../lib/formatCurrency";
import { useTenant } from "../lib/tenantContext";

function MobileBottomNav({ active, setActive, canAccessSection }) {
  const mobileNavItems = [
    { name: "Dashboard", label: "Overview", icon: LayoutDashboard },
    { name: "Orders", label: "Orders", icon: ShoppingBag },
    { name: "Products", label: "Products", icon: Package },
    { name: "Finances", label: "Finance", icon: Landmark },
    { name: "Settings", label: "Settings", icon: Settings },
  ].filter((item) => !canAccessSection || canAccessSection(item.name));

  return (
    <nav className="mobileBottomNav" aria-label="Mobile Navigation">
      {mobileNavItems.map((item) => {
        const Icon = item.icon;
        const isActive = active === item.name;
        return (
          <button
            type="button"
            key={item.name}
            className={`mobileNavItem ${isActive ? "active" : ""}`}
            onClick={() => setActive(item.name)}
            aria-pressed={isActive}
          >
            <Icon />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

const fallbackCategoryRecords = fallbackCategoryNames
  .filter((category) => category !== "All")
  .map((name, index) => {
    const slug = categoryToSlug(name);
    return {
      id: slug,
      name,
      slug,
      description: categoryDetails[slug]?.description || "",
      image: categoryDetails[slug]?.image || "/brand-mark.svg",
      parentSlug: "",
      status: "Active",
      sortOrder: (index + 1) * 10,
    };
  });

const navItems = [
  { name: "Dashboard", icon: LayoutDashboard, section: "OVERVIEW" },
  { name: "Analytics", icon: BarChart3, section: "OVERVIEW" },
  { name: "Events", icon: Activity, section: "OVERVIEW" },
  { name: "Orders", icon: ShoppingBag, section: "COMMERCE" },
  { name: "COD Queue", icon: Phone, section: "COMMERCE" },
  { name: "Returns & RMA", icon: RotateCcw, section: "COMMERCE" },
  { name: "Products", icon: Package, section: "COMMERCE" },
  { name: "Price Calculator", icon: Calculator, section: "COMMERCE" },
  { name: "Categories", icon: Tags, section: "COMMERCE" },
  { name: "Inventory", icon: Boxes, section: "COMMERCE" },
  { name: "Customers", icon: Users, section: "COMMERCE" },
  { name: "Finances", icon: Landmark, section: "COMMERCE" },
  { name: "Shipping Hub", icon: Truck, section: "OPERATIONS" },
  { name: "Courier Ops", icon: Truck, section: "OPERATIONS" },
  { name: "Couriers", icon: Truck, section: "OPERATIONS" },
  { name: "Apps & Plugins", icon: Sparkles, section: "OPERATIONS" },
  { name: "Settings", icon: Settings, section: "OPERATIONS" }
];

const navPermissionMap = {
  Dashboard: "dashboard:read",
  Analytics: "dashboard:read",
  Events: "events:read",
  Orders: "orders:read",
  "COD Queue": "orders:read",
  "Returns & RMA": "orders:read",
  Products: "products:read",
  "Price Calculator": "products:read",
  Categories: "categories:read",
  Inventory: "inventory:read",
  Customers: "customers:read",
  Finances: "finance:read",
  "Shipping Hub": "couriers:read",
  "Courier Ops": "couriers:read",
  Couriers: "couriers:read",
  "Apps & Plugins": "plugins:read",
  Settings: "settings:read",
};

const SECTION_ROUTES = {
  Dashboard: "/workspace",
  Analytics: "/analytics",
  Events: "/events",
  Orders: "/orders",
  "COD Queue": "/orders/cod",
  "Returns & RMA": "/orders/returns",
  Products: "/products",
  "Price Calculator": "/calculator",
  Categories: "/categories",
  Inventory: "/inventory",
  Customers: "/customers",
  Finances: "/finances",
  "Shipping Hub": "/shipping",
  "Courier Ops": "/courier-ops",
  Couriers: "/couriers",
  "Apps & Plugins": "/plugins",
  Settings: "/settings",
};

const ROUTE_TO_SECTION = Object.fromEntries(
  Object.entries(SECTION_ROUTES).map(([section, path]) => [path, section]),
);

function getSectionFromLocation() {
  if (typeof window === "undefined") return "";
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  if (ROUTE_TO_SECTION[pathname]) return ROUTE_TO_SECTION[pathname];
  const section = new URLSearchParams(window.location.search).get("section");
  return navItems.some((item) => item.name === section) ? section : "";
}

const PRODUCT_COST_KEYS = ["fabric", "stitching", "embellishment", "packaging", "delivery", "other"];

function canUseAdminArea(user, area) {
  if (!area) return true;
  if (!user) return true;
  const roleSlug = String(user.roleSlug || user.role || "").trim().toLowerCase();
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (hasPermission(roleSlug, perms, area, Boolean(user.isPlatformSuperAdmin))) {
    return true;
  }
  const bareArea = String(area).split(":")[0];
  return perms.includes(area) || (bareArea && perms.includes(bareArea));
}

export default function AdminDashboard({ initialSection = "" }) {
  const [active, setActive] = useState(() => initialSection || getSectionFromLocation() || "Dashboard");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [showIntegrationsDrawer, setShowIntegrationsDrawer] = useState(false);
  const [showTenantCreateModal, setShowTenantCreateModal] = useState(null); // "workspace" | "store" | null
  const [tenantCreateName, setTenantCreateName] = useState("");
  const [tenantCreateStoreName, setTenantCreateStoreName] = useState("");
  const [tenantCreateCurrency, setTenantCreateCurrency] = useState("USD");
  const [tenantCreatePlatform, setTenantCreatePlatform] = useState("native");
  const [tenantCreating, setTenantCreating] = useState(false);
  const [tenantCreateError, setTenantCreateError] = useState("");
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef(null);
  const [activeSectionReady, setActiveSectionReady] = useState(false);

  useEffect(() => {
    if (!switcherOpen && !accountMenuOpen) return undefined;
    function handleOutsideClick(e) {
      if (switcherOpen && switcherRef.current && !switcherRef.current.contains(e.target)) {
        setSwitcherOpen(false);
      }
      if (accountMenuOpen && accountMenuRef.current && !accountMenuRef.current.contains(e.target)) {
        setAccountMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [switcherOpen, accountMenuOpen]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [selectedSizes, setSelectedSizes] = useState(["S", "M", "L"]);
  const [selectedColors, setSelectedColors] = useState([]);
  const [detectedColorsHint, setDetectedColorsHint] = useState([]);
  const [colorHexMap, setColorHexMap] = useState({});
  const [productAiDetecting, setProductAiDetecting] = useState(false);
  const [productAiResult, setProductAiResult] = useState(null);
  const [bottomOptions, setBottomOptions] = useState([]);
  const [enableBottomOptions, setEnableBottomOptions] = useState(false);
  const [newBottomName, setNewBottomName] = useState("");
  const [newBottomDelta, setNewBottomDelta] = useState(0);
  const [productCategory, setProductCategory] = useState("Kurtis");
  const [additionalCategories, setAdditionalCategories] = useState([]);
  const [categoryPrices, setCategoryPrices] = useState({});
  const [sizeSearch, setSizeSearch] = useState("");
  const [colorSearch, setColorSearch] = useState("");
  const [productMedia, setProductMedia] = useState([]);
  const [productImageUrl, setProductImageUrl] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [productPrice, setProductPrice] = useState(0);
  const [costPerItem, setCostPerItem] = useState(0);
  const [isNewProduct, setIsNewProduct] = useState(true);
  const [isBestsellerProduct, setIsBestsellerProduct] = useState(false);
  const [productStatus, setProductStatus] = useState("Active");
  const [showExtendedSizes, setShowExtendedSizes] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [showPriceCalcModal, setShowPriceCalcModal] = useState(false);
  const [priceCalcTargetProduct, setPriceCalcTargetProduct] = useState(null);
  const [isDraggingMedia, setIsDraggingMedia] = useState(false);
  const fileInputRef = useRef(null);
  const [costBreakdown, setCostBreakdown] = useState({ fabric: 0, stitching: 0, embellishment: 0, packaging: 0, delivery: 0, other: 0 });
  const [productSaving, setProductSaving] = useState(false);
  const productDetailsEditorRef = useRef(null);
  const [workspace, setWorkspace] = useState(null);
  const [activity, setActivity] = useState([]);
  const [tableDensity, setTableDensity] = useState(() => (typeof window !== "undefined" && localStorage.getItem("commerceos-admin-table-density")) || "comfortable");
  const [confirmModalState, setConfirmModalState] = useState({
    isOpen: false,
    title: "",
    message: "",
    confirmText: "Confirm",
    isDanger: true,
    onConfirm: null,
  });

  function requestConfirm({ title, message, confirmText = "Confirm", isDanger = true, onConfirm }) {
    setConfirmModalState({ isOpen: true, title, message, confirmText, isDanger, onConfirm });
  }

  function insertProductDetailsFormat(format) {
    const editor = productDetailsEditorRef.current;
    if (!editor) return;

    const start = editor.selectionStart ?? editor.value.length;
    const end = editor.selectionEnd ?? start;
    const selectedText = editor.value.slice(start, end);
    const needsNewLine = start > 0 && editor.value[start - 1] !== "\n";
    const prefix = format === "heading" ? "## " : "- ";
    const placeholder = format === "heading" ? "Section heading" : "Bullet point";
    const formatted = selectedText
      ? (format === "bullet" ? selectedText.split("\n").map((line) => line ? `${prefix}${line.replace(/^[-*]\s+/, "")}` : line).join("\n") : `${prefix}${selectedText.replace(/\n/g, " ")}`)
      : `${prefix}${placeholder}`;
    const nextValue = `${editor.value.slice(0, start)}${needsNewLine ? "\n" : ""}${formatted}${editor.value.slice(end)}`;
    const nextCursor = start + (needsNewLine ? 1 : 0) + formatted.length;

    editor.value = nextValue;
    editor.focus();
    editor.setSelectionRange(nextCursor, nextCursor);
  }

  useEffect(() => {
    function handleKeyDown(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCmdOpen((prev) => !prev);
        return;
      }
      const isInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
      if (event.key === "/" && !isInput) {
        event.preventDefault();
        const searchInput = document.querySelector(".inlineSearch input, .adminSearch input");
        if (searchInput) searchInput.focus();
      }
      if (event.key === "Escape") {
        if (cmdOpen) {
          setCmdOpen(false);
        } else if (switcherOpen) {
          setSwitcherOpen(false);
        } else if (accountMenuOpen) {
          setAccountMenuOpen(false);
        } else if (showProductForm) {
          setShowProductForm(false);
        } else if (confirmModalState.isOpen) {
          setConfirmModalState((prev) => ({ ...prev, isOpen: false }));
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [confirmModalState.isOpen, cmdOpen, switcherOpen, accountMenuOpen, showProductForm]);

  const tenant = useTenant();
  const { activeWorkspace, activeStore, lastRealtimeEvent } = tenant;
  const activeStoreId = activeStore?.id || "";
  const manufacturingEnabled = Boolean(activeWorkspace?.featureFlags?.manufacturingEnabled);
  const [products, setProducts] = useState([]);
  const [adminReady, setAdminReady] = useState(true);
  const [orders, setOrders] = useState([]);
  const [ordersConnected, setOrdersConnected] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState("");
  const [ordersLoadError, setOrdersLoadError] = useState("");
  const [ordersPagination, setOrdersPagination] = useState({ page: 1, pageSize: 50, total: 0, totalPages: 0 });
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [inventoryMovements, setInventoryMovements] = useState([]);
  const [catalogCategories, setCatalogCategories] = useState([]);
  const [categorySetupNeeded, setCategorySetupNeeded] = useState(false);
  const [categorySaving, setCategorySaving] = useState(false);
  const currentAdminUser = tenant.user;
  const adminAuthChecked = !tenant.loading;
  const [loggingOut, setLoggingOut] = useState(false);
  const [requestedOrderId, setRequestedOrderId] = useState("");
  const [requestedAdminFocus, setRequestedAdminFocus] = useState(null);
  const [metrics, setMetrics] = useState({
    totalSales: 0,
    orders: 0,
    customers: 0,
    products: 0,
    lowStock: 0,
  });

  async function deleteProduct(product) {
    const targetProduct = typeof product === "object" ? product : products.find((p) => String(p.id) === String(product));
    const productName = targetProduct?.name || "this product";
    const productId = targetProduct?.id || product;

    requestConfirm({
      title: "Remove Product",
      message: `Are you sure you want to remove "${productName}"? If it has order history, it will be archived and hidden from the store.`,
      confirmText: "Delete Product",
      isDanger: true,
      onConfirm: async () => {
        setCatalogLoading(true);
        setOrdersError("");
        setProducts((current) => current.filter((item) => String(item.id) !== String(productId)));
        try {
          const response = await apiFetch("/api/v1/catalog", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ productId }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(extractApiError(result, "Unable to remove product."));
          await loadAdminData();
          if (result.archived) {
            setOrdersError(`${productName} was archived because it may be linked to existing order history.`);
          }
        } catch (error) {
          setOrdersError(error.message || "Product deletion failed.");
          await loadAdminData();
        } finally {
          setCatalogLoading(false);
        }
      },
    });
  }

  async function duplicateProduct(product) {
    const productId = product?.id || product;
    if (!productId) return;
    setCatalogLoading(true);
    setOrdersError("");
    try {
      const response = await apiFetch(`/api/v1/catalog/${encodeURIComponent(productId)}/duplicate`, {
        method: "POST",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to duplicate product."));
      await loadAdminData();
      return result.product;
    } catch (error) {
      setOrdersError(error.message || "Unable to duplicate product.");
      throw error;
    } finally {
      setCatalogLoading(false);
    }
  }

  function handleTableDensityChange(newDensity) {
    setTableDensity(newDensity);
    if (typeof window !== "undefined") {
      localStorage.setItem("commerceos-admin-table-density", newDensity);
    }
  }

  // Keep every async admin action visibly busy without duplicating spinner logic
  // in each panel. Existing loading labels/icons remain the source of truth;
  // this observer adds the shared visual treatment to disabled processing buttons.
  useEffect(() => {
    if (!adminReady || !adminAuthChecked || !currentAdminUser) return undefined;

    const root = document.querySelector(".adminShell");
    if (!root) return undefined;

    const processingText = /\b(?:saving|loading|syncing|processing|voiding|adding|booking|checking|resetting|removing|creating|updating|uploading|publishing|exporting|logging out|testing|verifying|retrying|dispatching|refreshing)\b/i;

    const syncActionStates = () => {
      root.querySelectorAll("button").forEach((button) => {
        const text = button.textContent || "";
        const hasInlineSpinner = Boolean(button.querySelector(".spinIcon, .buttonSpinner"));
        const pending = button.disabled && (
          button.getAttribute("aria-busy") === "true" ||
          processingText.test(text) ||
          hasInlineSpinner
        );

        // Inline spinners already provide the same feedback; avoid rendering a
        // second pseudo-element spinner on those buttons.
        button.toggleAttribute("data-admin-loading", pending && !hasInlineSpinner);
      });
    };

    syncActionStates();
    const observer = new MutationObserver(syncActionStates);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled", "class"],
    });

    return () => observer.disconnect();
  }, [adminReady, adminAuthChecked, currentAdminUser]);

  useEffect(() => {
    // Purge legacy unscoped localStorage keys so Tenant A data never flashes into Tenant B
    try {
      localStorage.removeItem("commerceos-admin-products");
      localStorage.removeItem("commerceos-admin-orders");
      localStorage.removeItem("commerceos-admin-metrics");
      localStorage.removeItem("commerceos-admin-user");
    } catch {}

    const requestedSection = initialSection || getSectionFromLocation();
    const savedActiveSection = localStorage.getItem("commerceos-admin-active-section");
    if (requestedSection) {
      setActive(requestedSection);
    } else if (navItems.some((item) => item.name === savedActiveSection)) {
      setActive(savedActiveSection);
    }
    setActiveSectionReady(true);
    setAdminReady(true);
  }, []);

  // Reload live data whenever active workspace or store changes
  useEffect(() => {
    if (!adminAuthChecked || !currentAdminUser) return;
    refreshWorkspace();
  }, [adminAuthChecked, currentAdminUser?.id, activeWorkspace?.id, activeStoreId]);

  // Live SSE realtime updates (orders/inventory/catalog/courier/settlement events trigger debounced refresh)
  const sseRefreshTimerRef = useRef(null);
  const { subscribeRealtime } = tenant;
  useEffect(() => {
    if (!subscribeRealtime || !currentAdminUser) return undefined;
    return subscribeRealtime((evt) => {
      if (
        evt?.type === "order.created" ||
        evt?.type === "order.updated" ||
        evt?.type === "order.deleted" ||
        evt?.type === "inventory.updated" ||
        evt?.type === "catalog.updated" ||
        evt?.type === "courier.synced" ||
        evt?.type === "settlement.synced"
      ) {
        if (sseRefreshTimerRef.current) clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = setTimeout(() => {
          refreshWorkspace();
        }, 300);
      }
    });
  }, [subscribeRealtime, currentAdminUser?.id]);

  useEffect(() => {
    if (activeSectionReady) localStorage.setItem("commerceos-admin-active-section", active);
  }, [active, activeSectionReady]);

  useEffect(() => {
    const handlePopState = () => {
      const section = getSectionFromLocation();
      if (section) {
        setRequestedAdminFocus(null);
        setActive(section);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  function navigateAdminSection(section, options = {}) {
    if (!navItems.some((item) => item.name === section)) return;
    setRequestedAdminFocus(options.focus ? { section, focus: options.focus } : null);
    if (options.search !== undefined) setSearch(options.search);
    setActive(section);
    setSidebarOpen(false);
    localStorage.setItem("commerceos-admin-active-section", section);
    const baseRoute = SECTION_ROUTES[section] || "/workspace";
    const url = options.focus ? `${baseRoute}?focus=${encodeURIComponent(options.focus)}` : baseRoute;
    window.history[options.replace ? "replaceState" : "pushState"]({}, "", url);
  }

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter((product) =>
      [
        product.name,
        product.sku,
        product.articleNumber,
        product.category,
        product.subcategory,
        product.collection,
        ...(Array.isArray(product.categories) ? product.categories : []),
      ]
        .filter(Boolean)
        .some((val) => String(val).toLowerCase().includes(q))
    );
  }, [products, search]);

  function openPriceCalculatorForProduct(product = null) {
    setPriceCalcTargetProduct(product || null);
    setShowPriceCalcModal(true);
  }
  const totalProductCost = PRODUCT_COST_KEYS.reduce((sum, key) => sum + Number(costBreakdown[key] || 0), 0);
  const productGst = 0;
  const productTax = Math.round(Number(productPrice || 0) * 0.04);
  const productFinalProfit = Number(productPrice || 0) - totalProductCost - productGst - productTax;

  useEffect(() => {
    if (!showProductForm || !editingProduct?.seoTitle) return;
    const pageTitleField = document.querySelector('.productFormDrawer input[maxlength="70"]');
    if (pageTitleField) pageTitleField.value = editingProduct.seoTitle;
  }, [showProductForm, editingProduct]);

  function openNewProductForm() {
    setEditingProduct(null);
    setProductCategory("Kurtis");
    setAdditionalCategories([]);
    setCategoryPrices({});
    setSelectedSizes(["XS", "S", "M", "L", "XL"]);
    setSelectedColors([]);
    setDetectedColorsHint([]);
    setColorHexMap({});
    setProductAiDetecting(false);
    setProductAiResult(null);
    setEnableBottomOptions(true);
    setBottomOptions(DEFAULT_KURTI_BOTTOM_OPTIONS);
    setNewBottomName("");
    setNewBottomDelta(0);
    setProductMedia([]);
    setProductImageUrl("");
    setMediaError("");
    setProductPrice(0);
    setCostPerItem(0);
    setIsNewProduct(true);
    setIsBestsellerProduct(false);
    setProductStatus("Active");
    setShowUrlInput(false);
    setShowExtendedSizes(false);
    setCostBreakdown({ fabric: 0, stitching: 0, embellishment: 0, packaging: 0, delivery: 0, other: 0 });
    setShowProductForm(true);
  }

  function openEditProductForm(product) {
    if (!product) return;
    try {
      setEditingProduct(product);
      const primaryCat = product.category || "Kurtis";
      setProductCategory(primaryCat);
      const existingCats = Array.isArray(product.categories)
        ? product.categories
        : (Array.isArray(product.costBreakdown?.metadata?.categories || product.cost_breakdown?.metadata?.categories) ? (product.costBreakdown?.metadata?.categories || product.cost_breakdown?.metadata?.categories) : []);
      setAdditionalCategories(existingCats.filter((c) => normalizeCategory(c).toLowerCase() !== normalizeCategory(primaryCat).toLowerCase()));
      const existingPrices = (product.categoryPrices && typeof product.categoryPrices === "object" ? product.categoryPrices : null)
        || (product.costBreakdown?.metadata?.categoryPrices && typeof product.costBreakdown.metadata.categoryPrices === "object" ? product.costBreakdown.metadata.categoryPrices : null)
        || (product.cost_breakdown?.metadata?.categoryPrices && typeof product.cost_breakdown.metadata.categoryPrices === "object" ? product.cost_breakdown.metadata.categoryPrices : {});
      setCategoryPrices(existingPrices || {});

      const parsedSizes = Array.isArray(product.sizes) && product.sizes.length
        ? product.sizes
        : (typeof product.size === "string" ? (() => { try { const p = JSON.parse(product.size); return Array.isArray(p) ? p : ["XS", "S", "M", "L", "XL"]; } catch { return ["XS", "S", "M", "L", "XL"]; } })() : (Array.isArray(product.size) ? product.size : ["XS", "S", "M", "L", "XL"]));
      setSelectedSizes(parsedSizes);

      const parsedColors = Array.isArray(product.colors)
        ? product.colors
        : (Array.isArray(product.color) ? product.color : (typeof product.color === "string" ? (() => { try { const p = JSON.parse(product.color); return Array.isArray(p) ? p : [product.color]; } catch { return product.color ? [product.color] : []; } })() : []));
      setSelectedColors(parsedColors);

      setDetectedColorsHint(detectColorsFromText(product.name || ""));
      setColorHexMap(product.colorHexMap || {});
      setProductAiDetecting(false);
      setProductAiResult(null);
      const explicitEnable = product.enableBottomOptions !== undefined ? product.enableBottomOptions : null;
      const hasExplicitBottoms = Array.isArray(product.bottomOptions);
      const hasBottoms = hasExplicitBottoms && product.bottomOptions.length > 0 && explicitEnable !== false;
      const isExplicitlyDisabled = explicitEnable === false || (hasExplicitBottoms && product.bottomOptions.length === 0);
      if (isExplicitlyDisabled || !hasBottoms) {
        setEnableBottomOptions(false);
        setBottomOptions([]);
      } else {
        setEnableBottomOptions(true);
        setBottomOptions(product.bottomOptions || []);
      }
      setNewBottomName("");
      setNewBottomDelta(0);
      const existingColorImages = product.colorImages || product.color_images || product.costBreakdown?.metadata?.colorImages || {};

      let rawImages = [];
      if (Array.isArray(product.images) && product.images.length) {
        rawImages = product.images;
      } else if (typeof product.images === "string") {
        try { const p = JSON.parse(product.images); rawImages = Array.isArray(p) ? p : [product.images]; } catch { rawImages = [product.images]; }
      } else if (product.image) {
        rawImages = [product.image];
      } else if (Array.isArray(product.img) && product.img.length) {
        rawImages = product.img;
      } else if (typeof product.img === "string") {
        try { const p = JSON.parse(product.img); rawImages = Array.isArray(p) ? p : [product.img]; } catch { rawImages = [product.img]; }
      }

      setProductMedia(rawImages.filter(Boolean).map((src, index) => {
        let assignedColor = "";
        if (existingColorImages && typeof existingColorImages === "object") {
          for (const [col, imgs] of Object.entries(existingColorImages)) {
            const arr = Array.isArray(imgs) ? imgs : [imgs];
            if (arr.includes(src)) {
              assignedColor = col;
              break;
            }
          }
        }
        return {
          id: `existing-${product.id}-${index}`,
          name: `Product image ${index + 1}`,
          src,
          colorTag: assignedColor,
        };
      }));
      setProductImageUrl("");
      setMediaError("");
      setProductPrice(Number(product.price || 0));
      setCostPerItem(Number(product.costTotalPkr || product.cost_total_pkr || product.costBreakdown?.fabric || 0));
      setIsNewProduct(Boolean(product.isNew ?? product.new));
      setIsBestsellerProduct(Boolean(product.isBestseller ?? product.bestsellere));
      setProductStatus(product.status || (product.instock !== false ? "Active" : "Archived"));
      setShowUrlInput(false);
      setShowExtendedSizes(false);
      setCostBreakdown({ fabric: 0, stitching: 0, embellishment: 0, packaging: 0, delivery: 0, other: 0, ...(product.costBreakdown || {}) });
      setShowProductForm(true);
    } catch (err) {
      console.error("Failed to open edit product form:", err);
      setShowProductForm(true);
    }
  }

  async function loadOrders({ page = 1, search = "", status = "", source = "", paymentStatus = "", includeArchived = false } = {}) {
    setOrdersLoading(true);
    setOrdersError("");
    setOrdersLoadError("");
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(page));
      qs.set("pageSize", String(ordersPagination.pageSize || 50));
      if (search) qs.set("search", search);
      if (status) qs.set("status", status);
      if (source) qs.set("source", source);
      if (paymentStatus) qs.set("paymentStatus", paymentStatus);
      if (includeArchived) qs.set("includeArchived", "true");
      const response = await apiFetch(`/api/v1/orders?${qs.toString()}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) {
        const error = new Error(extractApiError(result, "Orders could not be loaded."));
        error.status = response.status;
        throw error;
      }
      const formatted = (result.data || []).map((order) => {
        const total = Number(order.total_order_value_pkr ?? order.total_pkr ?? order.total ?? 0);
        const subtotal = Number(order.product_subtotal_pkr ?? order.subtotal_pkr ?? order.total_pkr ?? order.total ?? 0);
        const delivery = Number(order.delivery_charges_pkr ?? order.delivery_pkr ?? 0);
        const advance = Number(order.amount_payable_in_advance_pkr ?? 0);
        const onDelivery = Number(order.amount_payable_on_delivery_pkr ?? Math.max(0, total - advance));
        const tagsList = Array.isArray(order.tags) ? order.tags : [];
        const detectedSource = tagsList.find((t) => ["Instagram DM", "WhatsApp", "Phone call", "Walk-in", "Facebook", "Manual"].includes(t)) || (tagsList.includes("Custom order") ? "Admin Custom" : "Storefront");
        const detectedDeliveryMethod = tagsList.find((t) => ["PostEx", "Rider / same city", "Customer pickup", "Staff delivery", "Manual courier", "PostEx later"].includes(t)) || (order.courier_tracking_number ? "PostEx" : "Manual / Rider");
        const orderItems = Array.isArray(order.items) && order.items.length
          ? order.items
          : (Array.isArray(order.order_items) && order.order_items.length ? order.order_items : []);
        const orderNotes = cleanUserNote(order.internal_notes || order.notes || "");

        return {
          rawId: order.id,
          raw: order,
          jevCodShield: order.jevCodShield || null,
          id: `#${order.order_number}`,
          customer: order.shipping_full_name || order.guest_name || "Guest",
          city: order.shipping_city || "—",
          total,
          productSubtotal: subtotal,
          deliveryCharges: delivery,
          amountPayableInAdvance: advance,
          amountPayableOnDelivery: onDelivery,
          paymentMethod: (() => {
            const method = String(order.payment_method || "").toLowerCase();
            return method === "full_advance" || method === "bank_deposit" || (total > 0 && advance >= total && delivery === 0)
              ? "Full advance payment"
              : advance > 0
                ? "COD — delivery advance"
                : "Cash on Delivery";
          })(),
          paymentReference: order.payment_reference || "",
          confirmationStatus: "Confirmed",
          paymentDetails: order.payment_details_snapshot || {},
          ...(() => {
            const rawStatus = String(order.status || "").trim();
            const rawCourierStatus = String(order.courier_status || "").trim();
            const rawTracking = String(order.courier_tracking_number || order.tracking_number || "").trim();
            const hasRealTracking = Boolean(rawTracking && !rawTracking.startsWith("MANUAL-"));
            const isExplicitUnbooked = !hasRealTracking && (
              rawStatus.toLowerCase().includes("unbook") ||
              rawCourierStatus.toLowerCase().includes("unbook") ||
              rawStatus.toLowerCase().includes("unassigned") ||
              rawCourierStatus.toLowerCase().includes("unassigned")
            );

            let effectiveStatus;
            if (isExplicitUnbooked) {
              effectiveStatus = "Unbooked";
            } else if (hasRealTracking) {
              const raw = order.courier_raw_status || order.courier_status || order.status || "";
              if (!raw || raw.toLowerCase() === "unbooked" || raw.toLowerCase() === "pending" || raw.toLowerCase() === "unassigned") {
                effectiveStatus = "Booked";
              } else {
                effectiveStatus = formatOrderStatus(raw);
              }
            } else {
              const raw = order.status || order.courier_status || "";
              effectiveStatus = (!raw || raw.toLowerCase() === "pending") ? "Unbooked" : formatOrderStatus(raw);
            }

            return {
              status: effectiveStatus,
              postexStatus: effectiveStatus,
              courierRawStatus: isExplicitUnbooked ? "Unbooked" : (hasRealTracking && (order.courier_raw_status || "").toLowerCase() === "unbooked" ? "Booked" : (order.courier_raw_status || order.courier_status || "")),
              courierNormalizedStatus: isExplicitUnbooked ? "unassigned" : (hasRealTracking && (order.courier_normalized_status || "").toLowerCase() === "unassigned" ? "booked" : (order.courier_normalized_status || "unassigned")),
              courierServiceType: order.courier_service_type || "",
              paymentStatus: formatPaymentStatus(order.payment_proof_status || order.payment_status || "", { advance, total }),
              fulfillmentStatus: isExplicitUnbooked ? "Unfulfilled" : (order.fulfillment_status || (hasRealTracking ? "Booked with PostEx" : "Unfulfilled")),
              tracking: hasRealTracking ? rawTracking : "",
            };
          })(),
          phone: order.shipping_phone || order.guest_phone || "",
          address: [order.shipping_address || order.shipping_line1, order.shipping_city, order.shipping_postal_code].filter(Boolean).join(", "),
          email: order.customer_email || order.guest_email || "",
          items: orderItems,
          order_items: orderItems,
          notes: orderNotes,
          internalNotes: orderNotes,
          source: detectedSource,
          deliveryMethod: detectedDeliveryMethod,
          pickupAddressCode: order.pickup_address_code || order.courier_response?.pickupAddressCode || "",
          pickupCity: order.pickup_city || order.courier_response?.pickupCity || "",
          pickupAddress: order.pickup_address || order.courier_response?.pickupAddress || "",
          returnAddressCode: order.return_address_code || order.courier_response?.returnAddressCode || order.pickup_address_code || order.courier_response?.pickupAddressCode || "",
          returnCity: order.return_city || order.courier_response?.returnCity || order.pickup_city || order.courier_response?.pickupCity || "",
          returnAddress: order.return_address || order.courier_response?.returnAddress || order.pickup_address || order.courier_response?.pickupAddress || "",
          tags: tagsList,
          risk: order.risk || "Standard COD",
          operation: order.operation || null,
          operationStorageAvailable: order.operation_storage_available !== false,
          operationEvents: Array.isArray(order.operation_events) ? order.operation_events : [],
          createdAt: order.created_at,
          date: new Date(order.created_at).toLocaleString("en-PK", {
            day: "numeric",
            month: "short",
            hour: "numeric",
            minute: "2-digit",
          }),
        };
      });
      setOrders(formatted);
      setOrdersPagination(result.pagination || { page, pageSize: ordersPagination.pageSize, total: formatted.length, totalPages: formatted.length ? 1 : 0 });
      setOrdersConnected(true);
      // Orders are the shared source for Finance and Inventory. Render them as
      // soon as their request completes; catalog/dashboard enrichment must not
      // keep the entire admin workspace behind the Orders loading screen.
      setOrdersLoading(false);
    } catch (loadError) {
      setOrdersConnected(false);
      setOrdersError(loadError.message);
      setOrdersLoadError(loadError.message);
    } finally {
      setOrdersLoading(false);
    }
  }

  // Orders and the catalogue/dashboard load side by side. Chaining them meant
  // a failing orders request left Products, Inventory and Finance permanently
  // empty, and every page change refetched the whole catalogue.
  function refreshWorkspace() {
    void loadAdminData().catch((adminDataError) => {
      console.error("Admin workspace data load failed", adminDataError);
    });
    return loadOrders();
  }

  async function loadAdminData() {
    setCatalogLoading(true);
    try {
      const [catalogResponse, dashboardResponse, categoriesResponse] = await Promise.all([
        apiFetch("/api/v1/catalog", { cache: "no-store" }),
        apiFetch("/api/v1/dashboard/metrics", { cache: "no-store" }),
        apiFetch("/api/v1/categories", { cache: "no-store" }),
      ]);
      const catalog = await catalogResponse.json();
      const dashboard = await dashboardResponse.json();
      const categories = await categoriesResponse.json();
      if (!catalogResponse.ok) throw new Error(extractApiError(catalog, "Unable to load catalogue."));
      if (!dashboardResponse.ok) throw new Error(extractApiError(dashboard, "Unable to load dashboard."));
      if (!categoriesResponse.ok) throw new Error(extractApiError(categories, "Unable to load categories."));
      setProducts(catalog.products || []);
      setInventoryMovements(catalog.movements || []);
      setCatalogCategories(categories.categories || []);
      setCategorySetupNeeded(Boolean(categories.needsSetup));
      setMetrics(dashboard.metrics || metrics);
    } finally {
      setCatalogLoading(false);
    }
  }

  async function addProduct(event) {
    event.preventDefault();
    if (productSaving) return;
    const productForm = event.currentTarget;
    const form = new FormData(productForm);
    setProductSaving(true);
    setCatalogLoading(true);
    try {
      const { urls: mediaImages, items: finalMediaItems } = await uploadProductMedia();
      const colorImagesMap = {};
      if (selectedColors.length > 0) {
        selectedColors.forEach((c) => {
          colorImagesMap[c] = [];
        });
        (finalMediaItems || []).forEach((item) => {
          if (item.colorTag && colorImagesMap[item.colorTag]) {
            colorImagesMap[item.colorTag].push(item.src);
          }
        });
        Object.keys(colorImagesMap).forEach((c) => {
          if (!colorImagesMap[c].length) delete colorImagesMap[c];
        });
      }
      const seoTitle = String(form.get("seoTitle") || "").trim();
      const name = String(form.get("name") || "").trim();
      const priceVal = Number(form.get("price") || 0);
      const compareVal = Number(form.get("comparePrice") || 0) || null;
      const costVal = Number(form.get("costPerItem") || 0);
      const stockVal = Number(form.get("stock") || 0);
      const skuVal = String(form.get("sku") || "").trim();
      const categoryVal = form.get("category") || productCategory;
      const cleanAdditional = additionalCategories
        .map((c) => String(c || "").trim())
        .filter((c) => c && normalizeCategory(c).toLowerCase() !== normalizeCategory(categoryVal).toLowerCase());
      const allCategories = [categoryVal, ...cleanAdditional];
      const cleanCategoryPrices = {};
      Object.entries(categoryPrices || {}).forEach(([cat, pr]) => {
        if (Number(pr) > 0 && allCategories.some((c) => normalizeCategory(c).toLowerCase() === normalizeCategory(cat).toLowerCase())) {
          cleanCategoryPrices[cat] = Number(pr);
        }
      });
      const subcategoryVal = form.get("subcategory") || "";
      const collectionVal = String(form.get("collection") || "").trim();
      const statusVal = form.get("status") || productStatus || "Active";
      const tagsList = String(form.get("tags") || "").split(",").map((t) => t.trim()).filter(Boolean);
      const instagramUrl = String(form.get("instagramVideoUrl") || "").trim();
      const finalBottomOptions = enableBottomOptions
        ? bottomOptions.filter((opt) => opt && opt.name && String(opt.name).trim()).map((opt) => ({
          name: String(opt.name).trim(),
          priceDelta: Math.max(0, Number(opt.priceDelta || 0)),
        }))
        : [];

      const existingBreakdown = editingProduct?.costBreakdown || editingProduct?.cost_breakdown || {};
      const existingMeta = existingBreakdown?.metadata || {};
      const existingCostTotal = Number(editingProduct?.costTotalPkr ?? editingProduct?.cost_total_pkr ?? 0);
      const stateBreakdownSum = Number(costBreakdown?.fabric || 0) + Number(costBreakdown?.stitching || 0) + Number(costBreakdown?.embellishment || 0) + Number(costBreakdown?.packaging || 0);
      const useStateBreakdown = stateBreakdownSum > 0 && Math.abs(costVal - stateBreakdownSum) < 5;
      const keepDetailedBreakdown = Boolean(!useStateBreakdown && editingProduct && Math.abs(costVal - existingCostTotal) < 0.01 && Object.keys(existingBreakdown).length > 0);
      const activeBreakdownSource = useStateBreakdown ? costBreakdown : (keepDetailedBreakdown ? existingBreakdown : null);

      const productTypeVal = String(form.get("productType") || "").trim() || "simple";
      const brandVal = String(form.get("brand") || "").trim();
      const barcodeVal = String(form.get("barcode") || "").trim();
      const weightGramsRaw = form.get("weightGrams");
      const weightGramsVal = weightGramsRaw !== null && weightGramsRaw !== "" ? Number(weightGramsRaw) : null;
      const seoDescVal = String(form.get("seoDescription") || "").trim();

      const productPayload = {
        name,
        description: form.get("description") || "",
        category: categoryVal,
        categories: allCategories,
        categoryPrices: cleanCategoryPrices,
        subcategory: subcategoryVal,
        collection: collectionVal,
        productType: productTypeVal,
        brand: brandVal,
        barcode: barcodeVal,
        weightGrams: Number.isFinite(weightGramsVal) ? weightGramsVal : null,
        seoTitle: seoTitle || name,
        seoDescription: seoDescVal,
        price: priceVal,
        compare_at_price: compareVal,
        bottomOptions: finalBottomOptions,
        enableBottomOptions: Boolean(enableBottomOptions && finalBottomOptions.length > 0),
        sku: skuVal,
        sizes: selectedSizes,
        colors: selectedColors,
        colorHexMap: {
          ...colorHexMap,
          ...Object.fromEntries(selectedColors.map((c) => [c, colorHexMap[c] || getColorHex(c)])),
        },
        variants: selectedSizes.flatMap((size) => selectedColors.map((color) => ({
          size,
          color,
          sku: `${skuVal || "SKU"}-${size}-${color}`.replace(/\s+/g, "-").toUpperCase(),
          stock: Math.max(0, Math.floor(stockVal / Math.max(1, selectedSizes.length * selectedColors.length))),
          image: colorImagesMap[color]?.[0] || mediaImages[0] || "",
        }))),
        colorImages: colorImagesMap,
        tags: tagsList,
        status: statusVal,
        publishDate: editingProduct?.publishDate || existingMeta.publishDate || new Date().toISOString().split("T")[0],
        images: mediaImages.length
          ? mediaImages
          : ["/brand-mark.svg"],
        delivery_fee_mode: editingProduct?.deliveryFeeMode || editingProduct?.delivery_fee_mode || "inherit",
        delivery_fee_pkr: editingProduct?.deliveryFee ?? editingProduct?.delivery_fee_pkr ?? null,
        deliveryInfo: editingProduct?.deliveryInfo || existingMeta.deliveryInfo || "",
        instagramVideoUrl: instagramUrl,
        cost_total_pkr: costVal,
        cost_breakdown: {
          ...(activeBreakdownSource || {}),
          fabric: activeBreakdownSource ? Number(activeBreakdownSource.fabric ?? costVal) : costVal,
          stitching: activeBreakdownSource ? Number(activeBreakdownSource.stitching || 0) : 0,
          embellishment: activeBreakdownSource ? Number(activeBreakdownSource.embellishment || 0) : 0,
          packaging: activeBreakdownSource ? Number(activeBreakdownSource.packaging || 0) : 0,
          delivery: activeBreakdownSource ? Number(activeBreakdownSource.delivery || 0) : 0,
          other: activeBreakdownSource ? Number(activeBreakdownSource.other || activeBreakdownSource.commercial || 0) : 0,
          metadata: {
            ...existingMeta,
            fabricDetails: editingProduct?.fabricDetails || existingMeta.fabricDetails || "",
            careInstructions: editingProduct?.careInstructions || existingMeta.careInstructions || "",
            deliveryInfo: editingProduct?.deliveryInfo || existingMeta.deliveryInfo || "",
            instagramVideoUrl: instagramUrl,
            vendor: brandVal || existingMeta.vendor || activeWorkspace?.name || "CommerceOS",
            barcode: barcodeVal || existingMeta.barcode || "",
            weight: weightGramsVal ?? existingMeta.weight ?? "",
            weightUnit: existingMeta.weightUnit || "g",
            countryOfOrigin: existingMeta.countryOfOrigin || activeStore?.countryCode || "",
            hsTariffCode: existingMeta.hsTariffCode || "",
            seoTitle: seoTitle || name,
            seoDescription: seoDescVal,
            urlHandle: String(form.get("urlHandle") || "").trim() || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
            bottomOptions: finalBottomOptions,
            enableBottomOptions: Boolean(enableBottomOptions && finalBottomOptions.length > 0),
            compareAtPrice: compareVal,
            status: statusVal,
            productType: productTypeVal,
            categories: allCategories,
            categoryPrices: cleanCategoryPrices,
            tags: tagsList,
            publishDate: editingProduct?.publishDate || existingMeta.publishDate || new Date().toISOString().split("T")[0],
            colorImages: colorImagesMap,
            variants: selectedSizes.flatMap((size) => selectedColors.map((color) => ({
              size,
              color,
              sku: `${skuVal || "SKU"}-${size}-${color}`.replace(/\s+/g, "-").toUpperCase(),
              stock: Math.max(0, Math.floor(stockVal / Math.max(1, selectedSizes.length * selectedColors.length))),
              image: colorImagesMap[color]?.[0] || mediaImages[0] || "",
            }))),
          },
        },
      };

      productPayload.is_new = isNewProduct;
      productPayload.is_bestseller = isBestsellerProduct;

      const response = await apiFetch("/api/v1/catalog", {
        method: editingProduct ? "PATCH" : "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(editingProduct ? { productId: editingProduct.id } : {}),
          product: productPayload,
          stock: stockVal,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save product."));
      await loadAdminData();
      setProductMedia([]);
      setMediaError("");
      setEditingProduct(null);
      setShowProductForm(false);
    } catch (saveError) {
      setOrdersError(saveError.message);
      setMediaError(saveError.message);
    } finally {
      setProductSaving(false);
      setCatalogLoading(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      try {
        localStorage.removeItem("commerceos-admin-user");
        localStorage.removeItem("commerceos-admin-orders");
        localStorage.removeItem("commerceos-admin-metrics");
      } catch { }
      setActiveTenantHeaders({ workspaceId: "", storeId: "" });
      await apiFetch("/api/v1/auth/logout", { method: "POST" });
    } finally {
      window.location.href = "/";
    }
  }

  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  /**
   * Normalizes any browser-decodable image (PNG, JPG, WEBP, AVIF) onto a studio-white
   * HTML5 canvas and exports compact JPEG base64 bytes required by TypeSafe Jev.
   */
  function convertSourceToJpegBase64(src, maxSide = 1024) {
    return new Promise((resolve, reject) => {
      const img = new window.Image();
      if (/^https?:\/\//i.test(src)) {
        img.crossOrigin = "anonymous";
      }
      img.onload = () => {
        try {
          const naturalW = img.naturalWidth || img.width || 512;
          const naturalH = img.naturalHeight || img.height || 512;
          const scale = Math.min(1, maxSide / Math.max(naturalW, naturalH));
          const w = Math.max(1, Math.round(naturalW * scale));
          const h = Math.max(1, Math.round(naturalH * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Canvas 2D context unavailable."));
            return;
          }
          // Fill studio white so transparent PNG backgrounds don't render black in JPEG
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
          const commaIdx = dataUrl.indexOf(",");
          resolve(commaIdx > 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error("Unable to decode image in browser."));
      img.src = src;
    });
  }

  async function runJevProductDetection(itemsToScan = []) {
    const targets = Array.isArray(itemsToScan) && itemsToScan.length > 0
      ? itemsToScan
      : productMedia.length > 0
        ? [productMedia[0]]
        : [null];

    const titleInput = typeof document !== "undefined"
      ? document.querySelector('#shopify-product-form input[name="name"]')
      : null;
    const descInput = typeof document !== "undefined"
      ? document.querySelector("#product-details-editor")
      : null;
    const currentTitle = titleInput?.value?.trim() || editingProduct?.name || "";
    const currentDesc = descInput?.value?.trim() || "";
    const candidateCategories = (mainCategoryOptions || []).map((c) => c.name).filter(Boolean);

    if (!targets[0] && !currentTitle && !currentDesc) {
      setProductAiResult({
        ok: false,
        configured: true,
        error: "Upload a product photo or enter a title first so Jev AI can detect colors.",
      });
      return;
    }

    setProductAiDetecting(true);
    try {
      let latestResult = null;
      const aggregatedAutoColors = [];
      const aggregatedHexMap = {};

      for (const mediaItem of targets.slice(0, 4)) {
        const payload = {
          title: currentTitle,
          description: currentDesc,
          candidateCategories,
        };

        if (mediaItem?.src) {
          try {
            payload.imageBase64 = await convertSourceToJpegBase64(mediaItem.src, 1024);
          } catch {
            if (/^https?:\/\//i.test(mediaItem.src)) {
              payload.imageUrl = mediaItem.src;
            }
          }
        }

        const res = await apiFetch("/api/v1/catalog/ai-detect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error?.message || data?.message || "Jev AI color detection failed.");
        }
        latestResult = data;
        if (!data.configured || !data.ok) break;

        if (Array.isArray(data.autoSelectedColors)) {
          for (const c of data.autoSelectedColors) {
            if (c && !aggregatedAutoColors.includes(c)) aggregatedAutoColors.push(c);
          }
        } else if (data.primaryColor && !aggregatedAutoColors.includes(data.primaryColor)) {
          aggregatedAutoColors.push(data.primaryColor);
        }
        if (data.colorHexMap && typeof data.colorHexMap === "object") {
          Object.assign(aggregatedHexMap, data.colorHexMap);
        }
        if (mediaItem?.id && data.primaryColor) {
          setProductMedia((prev) =>
            prev.map((m) => (m.id === mediaItem.id && !m.colorTag ? { ...m, colorTag: data.primaryColor } : m)),
          );
        }
      }

      if (latestResult?.ok && aggregatedAutoColors.length > 0) {
        setColorHexMap((prev) => {
          const next = { ...prev, ...aggregatedHexMap };
          for (const c of aggregatedAutoColors) {
            if (!next[c]) next[c] = getColorHex(c);
          }
          return next;
        });
        setSelectedColors((prev) => Array.from(new Set([...prev, ...aggregatedAutoColors])));
        setDetectedColorsHint((prev) => Array.from(new Set([...prev, ...aggregatedAutoColors])));
      }

      if (latestResult) {
        setProductAiResult({
          ...latestResult,
          autoSelectedColors: aggregatedAutoColors.length ? aggregatedAutoColors : latestResult.autoSelectedColors,
        });
      }
    } catch (err) {
      setProductAiResult({
        ok: false,
        configured: true,
        error: err.message || "Unable to analyze product colors with Jev AI.",
      });
    } finally {
      setProductAiDetecting(false);
    }
  }

  async function addProductFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    setMediaError("");

    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    const oversized = imageFiles.find((file) => file.size > 10 * 1024 * 1024);
    if (imageFiles.length !== files.length) {
      setMediaError("Please upload image files only: PNG, JPG, WEBP or AVIF.");
      return;
    }
    if (oversized) {
      setMediaError(`${oversized.name} is larger than 10MB.`);
      return;
    }
    if (productMedia.length + imageFiles.length > 8) {
      setMediaError("You can add up to 8 product photos.");
      return;
    }

    try {
      const items = await Promise.all(imageFiles.map(async (file) => {
        const detected = detectColorsFromText(file.name);
        const autoColor = detected.length ? detected[0] : "";
        return {
          id: `${file.name}-${file.lastModified}-${file.size}`,
          name: file.name,
          file,
          src: await readImageFile(file),
          colorTag: autoColor,
        };
      }));
      setProductMedia((current) => [...current, ...items]);
      if (items.length > 0) {
        void runJevProductDetection(items);
      }
    } catch (error) {
      setMediaError(error.message || "Unable to load these photos.");
    }
  }

  function addProductImageUrl() {
    const trimmedUrl = productImageUrl.trim();
    if (!trimmedUrl) {
      setMediaError("Paste an image link first.");
      return;
    }
    if (!/^https?:\/\//i.test(trimmedUrl) && !trimmedUrl.startsWith("/")) {
      setMediaError("Image URL must start with http://, https:// or /.");
      return;
    }
    if (productMedia.length >= 8) {
      setMediaError("You can add up to 8 product photos.");
      return;
    }
    setMediaError("");
    setProductImageUrl("");
    const newItem = { id: `url-${Date.now()}`, name: "External image", src: trimmedUrl };
    setProductMedia((current) => [...current, newItem]);
    void runJevProductDetection([newItem]);
  }

  function removeProductMedia(id) {
    setProductMedia((current) => current.filter((item) => item.id !== id));
  }

  function setMainCoverImage(index) {
    setProductMedia((prev) => {
      if (index === 0 || !prev[index]) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.unshift(item);
      return copy;
    });
  }

  async function uploadProductMedia() {
    if (!productMedia.length) return { urls: [], items: [] };
    const form = new FormData();
    const uploadItems = productMedia.filter((item) => item.file);
    uploadItems.forEach((item) => form.append("files", item.file, item.name));

    let uploadedUrls = [];
    if (uploadItems.length) {
      const response = await apiFetch("/api/v1/uploads/images", {
        method: "POST",
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to upload product photos."));
      uploadedUrls = [...(result.urls || [])];
    }

    const finalItems = productMedia.map((item) => ({
      src: item.file ? uploadedUrls.shift() : item.src,
      colorTag: item.colorTag || "",
    })).filter((item) => Boolean(item.src));

    return {
      urls: finalItems.map((i) => i.src),
      items: finalItems,
    };
  }

  function closeProductForm() {
    setShowProductForm(false);
    setEditingProduct(null);
    setProductCategory("Kurtis");
    setProductMedia([]);
    setProductImageUrl("");
    setMediaError("");
    setProductPrice(0);
    setCostPerItem(0);
    setShowUrlInput(false);
    setShowExtendedSizes(false);
  }

  async function updateProductDelivery(product, mode) {
    let fee = null;
    if (mode === "paid") {
      const entered = window.prompt(
        `Enter this product's COD delivery fee (${getCurrencySymbol()}):`,
        String(product.deliveryFee || 200)
      );
      if (entered === null) return;
      fee = Number(entered);
      if (!Number.isFinite(fee) || fee < 0) {
        setOrdersError("Please enter a valid delivery fee.");
        return;
      }
    }
    setCatalogLoading(true);
    try {
      const response = await apiFetch("/api/v1/catalog", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          productId: product.id,
          product: {
            delivery_fee_mode: mode,
            delivery_fee_pkr: fee,
          },
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to update delivery rule."));
      await loadAdminData();
    } catch (saveError) {
      setOrdersError(saveError.message);
      setMediaError(saveError.message);
    } finally {
      setCatalogLoading(false);
    }
  }

  async function adjustInventory(productId, change, reason, options = {}) {
    const response = await apiFetch("/api/v1/catalog", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "adjust",
        productId,
        change,
        reason,
        ...(options.setStock !== undefined ? { setStock: options.setStock } : {}),
        ...(options.lowStockThreshold !== undefined ? { lowStockThreshold: options.lowStockThreshold } : {}),
        ...(options.variants !== undefined ? { variants: options.variants } : {}),
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(extractApiError(result, "Unable to adjust inventory."));
      setOrdersError(error.message);
      throw error;
    }
    await loadAdminData();
  }

  async function updateProductQuick(productId, productUpdates = {}, options = {}) {
    setCatalogLoading(true);
    setOrdersError("");
    try {
      const response = await apiFetch("/api/v1/catalog", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          productId,
          product: productUpdates,
          ...(options.stock !== undefined ? { stock: options.stock } : {}),
          ...(options.lowStockThreshold !== undefined ? { lowStockThreshold: options.lowStockThreshold } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to update product."));
      await loadAdminData();
      return true;
    } catch (saveError) {
      setOrdersError(saveError.message);
      throw saveError;
    } finally {
      setCatalogLoading(false);
    }
  }

  async function handleApplyCalculatorPricing(calcData) {
    if (showProductForm) {
      setProductPrice(calcData.price);
      setCostPerItem(calcData.costPerItem);
      setCostBreakdown(calcData.costBreakdown);
      const compInput = document.querySelector('input[name="comparePrice"]');
      if (compInput) compInput.value = calcData.compareAtPrice || "";
      setShowPriceCalcModal(false);
      setPriceCalcTargetProduct(null);
      return;
    }

    const targetId = calcData.mode === "new" ? null : (calcData.productId || priceCalcTargetProduct?.id || null);
    if (targetId) {
      try {
        await updateProductQuick(targetId, {
          price: Number(calcData.price || 0),
          compare_at_price: Number(calcData.compareAtPrice || 0) || null,
          cost_total_pkr: Number(calcData.costPerItem || 0),
          cost_breakdown: calcData.costBreakdown || {},
        });
        setShowPriceCalcModal(false);
        setPriceCalcTargetProduct(null);
      } catch (err) {
        window.alert(err.message || "Unable to save calculated pricing to product.");
      }
      return;
    }

    setShowPriceCalcModal(false);
    setPriceCalcTargetProduct(null);
    openNewProductForm();
    setProductPrice(calcData.price);
    setCostPerItem(calcData.costPerItem);
    setCostBreakdown(calcData.costBreakdown);
    setProductCategory(calcData.category || "Kurtis");
    setTimeout(() => {
      const nameInput = document.querySelector('input[name="name"]');
      if (nameInput) nameInput.value = calcData.name || "";
      const compInput = document.querySelector('input[name="comparePrice"]');
      if (compInput) compInput.value = calcData.compareAtPrice || "";
    }, 50);
  }

  async function createCustomInventory(item) {
    setCatalogLoading(true);
    try {
      const response = await apiFetch("/api/v1/catalog", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          product: {
            name: item.name,
            description: "Custom inventory item",
            category: "Custom Inventory",
            price: 0,
            sku: item.sku,
            sizes: [],
            colors: [],
            images: ["/brand-mark.svg"],
            is_new: false,
            is_bestseller: false,
            delivery_fee_mode: "inherit",
            delivery_fee_pkr: null,
          },
          stock: item.stock,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to add custom inventory."));
      await loadAdminData();
      return true;
    } catch (saveError) {
      setOrdersError(saveError.message);
      setMediaError(saveError.message);
      throw saveError;
    } finally {
      setCatalogLoading(false);
    }
  }

  async function createProductionBatch(batch) {
    setCatalogLoading(true);
    try {
      const response = await apiFetch("/api/v1/inventory/production-batches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch) });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save production batch."));
      await loadAdminData();
      return result.batch;
    } catch (error) {
      setOrdersError(error.message);
      throw error;
    } finally { setCatalogLoading(false); }
  }

  async function saveCategory(payload) {
    setCategorySaving(true);
    setOrdersError("");
    try {
      const response = await apiFetch("/api/v1/categories", {
        method: payload.id ? "PATCH" : "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(payload.id ? { categoryId: payload.id } : {}),
          category: payload,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save category."));
      if (result.needsSetup) {
        setCategorySetupNeeded(true);
        setCatalogCategories(result.categories || fallbackCategoryRecords);
        setOrdersError("Category database migration is pending. Run npm run db:migrate before saving live categories.");
        return false;
      }
      await loadAdminData();
      return true;
    } catch (error) {
      setOrdersError(error.message);
      return false;
    } finally {
      setCategorySaving(false);
    }
  }

  async function archiveCategory(category, permanent = false) {
    setCategorySaving(true);
    setOrdersError("");
    try {
      const catId = category.id || category.slug;
      const permQs = permanent ? "?permanent=true" : "";
      const response = await apiFetch(`/api/v1/categories/${encodeURIComponent(catId)}${permQs}`, {
        method: "DELETE",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to archive category."));
      if (result.needsSetup) {
        setCategorySetupNeeded(true);
        setOrdersError("Category database migration is pending. Run npm run db:migrate before archiving categories.");
        return false;
      }
      await loadAdminData();
      return true;
    } catch (error) {
      setOrdersError(error.message);
      return false;
    } finally {
      setCategorySaving(false);
    }
  }

  const visibleNavItems = navItems.filter(
    (item) =>
      (item.name !== "Price Calculator" || manufacturingEnabled) &&
      canUseAdminArea(currentAdminUser, navPermissionMap[item.name]),
  );
  const canAccessActive = canUseAdminArea(currentAdminUser, navPermissionMap[active]);
  const mainCategoryOptions = catalogCategories.filter((category) => !category.parentSlug && category.status !== "Archived");
  const activeCategoryRecord = mainCategoryOptions.find((category) => category.name === productCategory) || mainCategoryOptions[0];
  const productSubcategoryOptions = activeCategoryRecord
    ? catalogCategories.filter((category) => category.parentSlug === activeCategoryRecord.slug && category.status !== "Archived")
    : [];

  // The admin dashboard depends on browser-only session, timezone and cached
  // catalogue state. Render a deterministic shell first to avoid React
  // hydration failures that disable sidebar interactions in production.
  if (!adminReady || !adminAuthChecked) {
    return <AdminLoadingShell />;
  }

  if (!currentAdminUser) return <AdminLogin />;

  const primaryStoreSlug = activeStore?.slug || tenant.stores?.[0]?.slug || "";
  const NAV_TREE = [
    { name: "Dashboard", label: "Home", icon: LayoutDashboard },
    {
      name: "Orders",
      label: "Orders",
      icon: ShoppingBag,
      children: [
        { name: "COD Queue", label: "COD Verification" },
        { name: "Returns & RMA", label: "Returns & RMA" },
      ],
    },
    {
      name: "Products",
      label: "Products",
      icon: Package,
      children: [
        { name: "Inventory", label: "Inventory" },
        { name: "Categories", label: "Collections" },
        ...(manufacturingEnabled ? [{ name: "Price Calculator", label: "Margin Calculator" }] : []),
      ],
    },
    { name: "Customers", label: "Customers", icon: Users },
    {
      name: "Shipping Hub",
      label: "Shipping",
      icon: Truck,
      children: [
        { name: "Courier Ops", label: "Dispatch Ops" },
        { name: "Couriers", label: "Carriers" },
      ],
    },
    { name: "Finances", label: "Finances", icon: Landmark },
    {
      name: "Analytics",
      label: "Analytics",
      icon: BarChart3,
      children: [{ name: "Events", label: "Tracking Events" }],
    },
    { name: "Apps & Plugins", label: "Apps", icon: Sparkles },
  ];

  const visibleTree = NAV_TREE.filter((item) => canUseAdminArea(currentAdminUser, navPermissionMap[item.name])).map(
    (item) => ({
      ...item,
      children: (item.children || []).filter((c) => canUseAdminArea(currentAdminUser, navPermissionMap[c.name])),
    }),
  );
  const canViewSettings = canUseAdminArea(currentAdminUser, navPermissionMap.Settings);
  const displayActiveLabel =
    active === "Dashboard" ? "Home" : active === "Shipping Hub" ? "Shipping" : active === "Apps & Plugins" ? "Apps" : active;

  async function handleCreateTenantEntity(e) {
    e.preventDefault();
    if (!tenantCreateName.trim() || tenantCreating) return;
    setTenantCreating(true);
    setTenantCreateError("");
    try {
      const endpoint = showTenantCreateModal === "workspace" ? "/api/v1/workspaces" : "/api/v1/stores";
      const payload =
        showTenantCreateModal === "workspace"
          ? {
              name: tenantCreateName.trim(),
              defaultCurrency: tenantCreateCurrency,
              storeName: tenantCreateStoreName.trim() || undefined,
              activate: true,
            }
          : { name: tenantCreateName.trim(), platformType: tenantCreatePlatform, currencyCode: tenantCreateCurrency };
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create."));
      const createdType = showTenantCreateModal;
      setShowTenantCreateModal(null);
      setTenantCreateName("");
      setTenantCreateStoreName("");
      setSwitcherOpen(false);
      if (createdType === "workspace" && data.workspace?.id) {
        await tenant.switchWorkspace(data.workspace.id);
      } else if (createdType === "store" && data.store?.id) {
        await tenant.switchStore(data.store.id);
      } else {
        await tenant.refreshContext();
      }
    } catch (err) {
      setTenantCreateError(err.message);
    } finally {
      setTenantCreating(false);
    }
  }

  return (
    <main className="adminShell">
      <aside className={sidebarOpen ? "adminSidebar sidebarVisible" : "adminSidebar"}>
        <div className="adminLogo">
          <img src="/brand-mark.svg" alt="CommerceOS" />
          <span>CommerceOS</span>
        </div>
        <button className="closeSidebar" onClick={() => setSidebarOpen(false)} aria-label="Close admin navigation"><X /></button>
        <nav aria-label="Workspace navigation">
          <div className="wsNavGroup">
            {visibleTree.map((item) => {
              const Icon = item.icon;
              const isParentActive = active === item.name;
              const hasActiveChild = item.children.some((c) => c.name === active);
              const isExpanded = isParentActive || hasActiveChild;
              return (
                <div className="wsNavBranch" key={item.name}>
                  <a
                    href={SECTION_ROUTES[item.name] || "/workspace"}
                    className={isParentActive ? "active" : hasActiveChild ? "hasActiveChild" : ""}
                    onClick={(event) => {
                      event.preventDefault();
                      navigateAdminSection(item.name);
                    }}
                  >
                    <Icon />
                    <span>{item.label}</span>
                  </a>
                  {item.children.length > 0 && isExpanded && (
                    <div className="wsNavChildren">
                      {item.children.map((child) => (
                        <a
                          key={child.name}
                          href={SECTION_ROUTES[child.name] || "/workspace"}
                          className={`wsNavSubLink ${active === child.name ? "active" : ""}`}
                          onClick={(event) => {
                            event.preventDefault();
                            navigateAdminSection(child.name);
                          }}
                        >
                          <span>{child.label}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="wsNavSectionLabel">Sales Channels</div>
          <div className="wsNavGroup">
            {primaryStoreSlug && (
              <a
                href={`/store/${primaryStoreSlug}`}
                target="_blank"
                rel="noreferrer"
                className="wsNavExternalLink"
              >
                <Store />
                <span>Online Store</span>
                <ExternalLink className="wsNavExtIcon" />
              </a>
            )}
            <a href="/returns" target="_blank" rel="noreferrer" className="wsNavExternalLink">
              <RotateCcw />
              <span>Returns Portal</span>
              <ExternalLink className="wsNavExtIcon" />
            </a>
            <a href="/track" target="_blank" rel="noreferrer" className="wsNavExternalLink">
              <Globe />
              <span>Order Tracking</span>
              <ExternalLink className="wsNavExtIcon" />
            </a>
          </div>
        </nav>

        <div className="wsSidebarFooter" ref={switcherRef}>
          {canViewSettings && (
            <a
              href={SECTION_ROUTES.Settings}
              className={`wsSidebarSettingsLink ${active === "Settings" ? "active" : ""}`}
              onClick={(event) => {
                event.preventDefault();
                navigateAdminSection("Settings");
              }}
            >
              <Settings size={15} />
              <span>Settings</span>
            </a>
          )}
          {switcherOpen && (
            <div className="wsSwitcherPopover" role="menu" aria-label="Workspace and Store Switcher">
              <div className="wsSwitcherLabel">Workspaces</div>
              <div className="wsSwitcherList">
                {(tenant.workspaces || []).map((ws) => {
                  const isCurrent = ws.id === activeWorkspace?.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      className={`wsSwitcherItem ${isCurrent ? "isActive" : ""}`}
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (!isCurrent) tenant.switchWorkspace(ws.id);
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {ws.name} ({ws.defaultCurrency})
                      </span>
                      {isCurrent && <Check size={13} />}
                    </button>
                  );
                })}
              </div>
              <div className="wsSwitcherDivider" />
              <div className="wsSwitcherLabel">Stores</div>
              <div className="wsSwitcherList">
                <button
                  type="button"
                  className={`wsSwitcherItem ${!activeStore ? "isActive" : ""}`}
                  onClick={() => {
                    setSwitcherOpen(false);
                    tenant.switchStore("all");
                  }}
                >
                  <span>All Stores</span>
                  {!activeStore && <Check size={13} />}
                </button>
                {(tenant.stores || []).map((st) => {
                  const isCurrent = st.id === activeStore?.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      className={`wsSwitcherItem ${isCurrent ? "isActive" : ""}`}
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (!isCurrent) tenant.switchStore(st.id);
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {st.name} ({st.currencyCode})
                      </span>
                      {isCurrent && <Check size={13} />}
                    </button>
                  );
                })}
              </div>
              <div className="wsSwitcherDivider" />
              <div className="wsSwitcherActions">
                <button
                  type="button"
                  className="wsSwitcherActionBtn"
                  onClick={() => {
                    setSwitcherOpen(false);
                    setTenantCreateError("");
                    setShowTenantCreateModal("store");
                  }}
                >
                  <Plus size={12} /> New Store
                </button>
                <button
                  type="button"
                  className="wsSwitcherActionBtn"
                  onClick={() => {
                    setSwitcherOpen(false);
                    setTenantCreateError("");
                    setShowTenantCreateModal("workspace");
                  }}
                >
                  <Plus size={12} /> Workspace
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            className="adminStoreCard"
            onClick={() => setSwitcherOpen((prev) => !prev)}
            aria-expanded={switcherOpen}
            aria-haspopup="menu"
            title="Switch workspace or store"
          >
            <div>{(activeWorkspace?.name || "C").slice(0, 1).toUpperCase()}</div>
            <span><b>{activeWorkspace?.name || "CommerceOS"}</b><small>{activeStore?.name || "All Stores"}</small></span>
            <ChevronDown style={{ transform: switcherOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }} />
          </button>
        </div>
      </aside>

      <section className="adminMain">
        {/* Ultra-Clean Centered-Search Executive Command Bar */}
        <header className="adminTopbar">
          <div className="wsTopbarLeft">
            <button className="adminMenu" onClick={() => setSidebarOpen(true)} aria-label="Open admin navigation"><Menu size={18} /></button>
            <div className="wsTopbarBreadcrumb">
              <span className="wsBreadcrumbRoot">{activeWorkspace?.name || "CommerceOS"}</span>
              <ChevronRight size={13} className="wsBreadcrumbSep" />
              <strong className="wsBreadcrumbCurrent">{displayActiveLabel}</strong>
            </div>
            {activeWorkspace && (
              <button
                type="button"
                className="wsStoreContextChip wsHideBelow1220"
                onClick={() => setSwitcherOpen((prev) => !prev)}
                title="Switch active store or workspace"
              >
                <span className={`wsLiveMiniDot ${tenant.sseConnected ? "isLive" : "isSyncing"}`} />
                <span>{activeStore?.name || "All Stores"}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            className="wsTopbarCommandSearch"
            onClick={() => setCmdOpen(true)}
            title="Search orders, products, customers (Ctrl+K / Cmd+K)"
          >
            <Search size={14} />
            <span>Search orders, products, customers...</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="adminTopActions">
            <button
              type="button"
              className="wsTopbarIconAction wsHideBelow1220"
              onClick={() => setShowIntegrationsDrawer(true)}
              title="Storefront Channels & API Keys"
            >
              <Plug size={14} />
              <span>Channels</span>
            </button>

            <NotificationsAndSecurityDrawer />

            <div className="wsAccountMenuWrap" ref={accountMenuRef}>
              <button
                type="button"
                className="wsAccountTrigger"
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                title={currentAdminUser?.email || currentAdminUser?.name || "Account"}
              >
                <span className="adminAvatar">
                  {(currentAdminUser?.name || "WO").slice(0, 2).toUpperCase()}
                </span>
                <span className="wsAccountName wsHideBelow1220">
                  {String(currentAdminUser?.name || "Owner").split(" ")[0]}
                </span>
                <ChevronDown size={13} className="wsHideBelow1220" />
              </button>

              {accountMenuOpen && (
                <div className="wsAccountPopover" role="menu" aria-label="Account menu">
                  <div className="wsAccountPopoverHead">
                    <b>{currentAdminUser?.name || "Workspace Owner"}</b>
                    <span>{currentAdminUser?.email || ""}</span>
                  </div>
                  <div className="wsSwitcherDivider" />
                  {currentAdminUser?.isPlatformSuperAdmin && (
                    <a href="/platform" className="wsAccountMenuItem" onClick={() => setAccountMenuOpen(false)}>
                      <Sparkles size={14} />
                      <span>Platform Super-Admin</span>
                    </a>
                  )}
                  <a href="/" className="wsAccountMenuItem" onClick={() => setAccountMenuOpen(false)}>
                    <ExternalLink size={14} />
                    <span>Public Website</span>
                  </a>
                  <button
                    type="button"
                    className="wsAccountMenuItem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setTenantCreateError("");
                      setShowTenantCreateModal("workspace");
                    }}
                  >
                    <Plus size={14} />
                    <span>Create New Workspace</span>
                  </button>
                  <div className="wsSwitcherDivider" />
                  <button
                    type="button"
                    className="wsAccountMenuItem isDanger"
                    onClick={handleLogout}
                    disabled={loggingOut}
                  >
                    <LogOut size={14} />
                    <span>{loggingOut ? "Signing out..." : "Sign out"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="adminContent">
          {tenant.switchError && <div className="adminErrorBanner">{tenant.switchError}</div>}
          {ordersError && active !== "Orders" && <div className="adminErrorBanner">{ordersError}</div>}
          {!canAccessActive && <div className="adminErrorBanner">You do not have access to this admin area.</div>}
          {canAccessActive && active === "Price Calculator" && !manufacturingEnabled && (
            <div className="adminErrorBanner">Manufacturing &amp; Margin Calculator is disabled for this workspace.</div>
          )}
          {canAccessActive && active === "Dashboard" && (
            <DashboardWorkspace
              setActive={navigateAdminSection}
              orders={orders}
              products={products}
              metrics={metrics}
              connected={ordersConnected}
              loading={ordersLoading || catalogLoading}
              ordersError={ordersLoadError}
              currentAdminUser={currentAdminUser}
              onRefresh={() => refreshWorkspace()}
              onAddProduct={() => {
                navigateAdminSection("Products");
                openNewProductForm();
              }}
              onOpenOrder={(order) => {
                setRequestedOrderId(order.order_number || order.id);
                navigateAdminSection("Orders");
              }}
            />
          )}
          {canAccessActive && active === "Events" && <EventsWorkspace onNavigateToSettings={() => navigateAdminSection("Settings", { focus: "Tracking" })} onNavigateToOrder={(orderId) => { setRequestedOrderId(orderId); navigateAdminSection("Orders"); }} />}
          {canAccessActive && active === "Products" && (
            <ProductsWorkspace
              products={filteredProducts}
              allProducts={products}
              categories={catalogCategories}
              orders={orders}
              search={search}
              setSearch={setSearch}
              onAdd={openNewProductForm}
              onEdit={openEditProductForm}
              onDelete={deleteProduct}
              onDuplicate={duplicateProduct}
              onQuickUpdate={updateProductQuick}
              onAdjustStock={adjustInventory}
              onOpenCalculator={manufacturingEnabled ? openPriceCalculatorForProduct : null}
              onNavigateToInventory={(focus) => navigateAdminSection("Inventory", { focus: focus || "stock" })}
              onNavigateToCategories={() => navigateAdminSection("Categories")}
              onRefreshCatalog={loadAdminData}
              onDeliveryChange={updateProductDelivery}
              loading={catalogLoading}
              initialView={requestedAdminFocus?.section === "Products" ? requestedAdminFocus.focus : ""}
              tableDensity={tableDensity}
              setTableDensity={handleTableDensityChange}
            />
          )}
          {canAccessActive && active === "Price Calculator" && manufacturingEnabled && (
            <ArticlePriceCalculator
              products={products}
              onApplyToProduct={handleApplyCalculatorPricing}
            />
          )}
          {canAccessActive && active === "Categories" && (
            <CategoriesWorkspace
              categories={catalogCategories}
              products={products}
              onSave={saveCategory}
              onArchive={archiveCategory}
              saving={categorySaving}
              needsSetup={categorySetupNeeded}
              onConfirmAction={({ title, message, confirmLabel, danger, onConfirm }) =>
                requestConfirm({
                  title,
                  message,
                  confirmText: confirmLabel || "Confirm",
                  isDanger: danger ?? true,
                  onConfirm,
                })
              }
              onNavigateToProducts={(categoryName) => {
                setSearch(categoryName);
                navigateAdminSection("Products");
              }}
            />
          )}
          {canAccessActive && active === "Orders" && <OrdersWorkspace rows={orders} products={products} pagination={ordersPagination} canExport={canUseAdminArea(currentAdminUser, "orders:export")} currentAdminUser={currentAdminUser} connected={ordersConnected} loading={ordersLoading} error={ordersError} onRetry={() => loadOrders()} onPageChange={(page) => loadOrders({ page })} onApplyFilters={(filters) => loadOrders(filters)} initialSelectedId={requestedOrderId} onInitialSelectionHandled={() => setRequestedOrderId("")} tableDensity={tableDensity} setTableDensity={handleTableDensityChange} onNavigateToEvents={() => navigateAdminSection("Events")} />}
          {canAccessActive && active === "Inventory" && (
            <InventoryWorkspace
              products={products}
              movements={inventoryMovements}
              orders={orders}
              connected={ordersConnected}
              currentAdminUser={currentAdminUser}
              manufacturingEnabled={manufacturingEnabled}
              onAdjust={adjustInventory}
              onQuickUpdateProduct={updateProductQuick}
              onAddProduct={openNewProductForm}
              onEditProduct={openEditProductForm}
              onOpenCalculator={openPriceCalculatorForProduct}
              onNavigateToProducts={(focus) => navigateAdminSection("Products", { focus })}
              onNavigateToFinances={(focus) => navigateAdminSection("Finances", { focus })}
              onCreateCustomInventory={createCustomInventory}
              onCreateProductionBatch={createProductionBatch}
              onRefreshCatalog={loadAdminData}
              onOpenOrder={(order) => {
                setRequestedOrderId(order.id);
                navigateAdminSection("Orders");
              }}
              initialView={requestedAdminFocus?.section === "Inventory" ? requestedAdminFocus.focus : ""}
            />
          )}
          {canAccessActive && active === "Analytics" && <AnalyticsSuiteWorkspace />}
          {canAccessActive && active === "COD Queue" && <CodConfirmationWorkspace />}
          {canAccessActive && active === "Returns & RMA" && <ReturnsRmaWorkspace />}
          {canAccessActive && active === "Customers" && <CustomersCrmWorkspace />}
          {canAccessActive && active === "Finances" && <FinancePanel orders={orders} products={products} connected={ordersConnected} currentAdminUser={currentAdminUser} initialTab={requestedAdminFocus?.section === "Finances" ? requestedAdminFocus.focus : ""} />}
          {canAccessActive && active === "Shipping Hub" && <ShippingHubWorkspace />}
          {canAccessActive && active === "Courier Ops" && <CourierOperationsPanel />}
          {canAccessActive && active === "Couriers" && <CouriersPanel />}
          {canAccessActive && active === "Apps & Plugins" && <PluginsWorkspace currentAdminUser={currentAdminUser} />}
          {canAccessActive && active === "Settings" && (
            <SettingsWorkspace
              initialTab={requestedAdminFocus?.section === "Settings" ? requestedAdminFocus.focus : ""}
              onConfirmAction={({ title, message, confirmLabel, danger, onConfirm }) =>
                requestConfirm({
                  title,
                  message,
                  confirmText: confirmLabel || "Confirm",
                  isDanger: danger ?? true,
                  onConfirm,
                })
              }
            />
          )}
        </div>
      </section>

      <CommandPalette
        isOpen={cmdOpen}
        onClose={() => setCmdOpen(false)}
        manufacturingEnabled={manufacturingEnabled}
        canNavigateSection={(section) =>
          (section !== "Price Calculator" || manufacturingEnabled) &&
          canUseAdminArea(currentAdminUser, navPermissionMap[section])
        }
        onNavigate={(section, opts) => navigateAdminSection(section, opts)}
        onOpenOrder={(order) => {
          setRequestedOrderId(order.orderNumber || order.id);
          navigateAdminSection("Orders");
        }}
      />

      {showIntegrationsDrawer && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(17, 20, 28, 0.48)", backdropFilter: "blur(3px)", zIndex: 10200, display: "flex", justifyContent: "flex-end" }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowIntegrationsDrawer(false); }}
        >
          <div style={{ width: "min(760px, 100vw)", height: "100%", background: "#fafafc", overflowY: "auto", padding: "24px", boxShadow: "-10px 0 36px rgba(17, 20, 28, 0.18)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px", paddingBottom: "14px", borderBottom: "1px solid #e5e8f0" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "19px", fontWeight: 700, color: "#11141c", letterSpacing: "-0.02em" }}>Store Channels, Webhooks &amp; API Keys</h2>
                <p style={{ margin: "3px 0 0", fontSize: "12.5px", color: "#5a6376" }}>Connect custom storefronts, manage webhooks, and issue scoped Bearer API keys.</p>
              </div>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowIntegrationsDrawer(false)} aria-label="Close channels drawer"><X size={18} /></button>
            </div>
            <IntegrationsWorkspace />
          </div>
        </div>
      )}

      {showTenantCreateModal && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(17, 20, 28, 0.48)", backdropFilter: "blur(3px)", zIndex: 10300, display: "grid", placeItems: "center", padding: "16px" }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowTenantCreateModal(null); }}
        >
          <form onSubmit={handleCreateTenantEntity} style={{ width: "min(440px, 100%)", background: "#ffffff", borderRadius: "14px", border: "1px solid #e5e8f0", padding: "24px", display: "grid", gap: "14px", boxShadow: "0 24px 56px rgba(17, 20, 28, 0.22)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: "17px", fontWeight: 700, color: "#11141c", letterSpacing: "-0.02em" }}>
                {showTenantCreateModal === "workspace" ? "Create New Workspace" : "Add Store to Workspace"}
              </h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowTenantCreateModal(null)} aria-label="Close modal"><X size={16} /></button>
            </div>
            {tenantCreateError && <div style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", padding: "9px 12px", borderRadius: "8px", fontSize: "12.5px" }}>{tenantCreateError}</div>}
            <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600, color: "#2d3444" }}>
              {showTenantCreateModal === "workspace" ? "Workspace / Brand Name" : "Store Name"}
              <input value={tenantCreateName} onChange={(e) => setTenantCreateName(e.target.value)} required placeholder={showTenantCreateModal === "workspace" ? "Khaadi Retail Group" : "Pakistan Flagship Store"} className="shopifyInput" />
            </label>
            {showTenantCreateModal === "workspace" && (
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600, color: "#2d3444" }}>
                Initial Store Name <span style={{ fontWeight: 400, color: "#8a93a6" }}>(optional)</span>
                <input value={tenantCreateStoreName} onChange={(e) => setTenantCreateStoreName(e.target.value)} placeholder="Defaults to Primary Store" className="shopifyInput" />
              </label>
            )}
            {showTenantCreateModal === "store" && (
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600, color: "#2d3444" }}>
                Channel Type
                <select value={tenantCreatePlatform} onChange={(e) => setTenantCreatePlatform(e.target.value)} className="shopifySelect">
                  <option value="native">Direct / Native Store</option>
                  <option value="custom_headless">Custom Headless Storefront (API)</option>
                </select>
              </label>
            )}
            <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600, color: "#2d3444" }}>
              Default Currency
              <select value={tenantCreateCurrency} onChange={(e) => setTenantCreateCurrency(e.target.value)} className="shopifySelect">
                {["USD", "EUR", "GBP", "PKR", "AED", "SAR", "INR", "CAD", "AUD"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", paddingTop: "4px" }}>
              <button type="button" onClick={() => setShowTenantCreateModal(null)} className="shopifyBtnSecondary">Cancel</button>
              <button type="submit" disabled={tenantCreating} className="shopifyBtnPrimary">{tenantCreating ? "Creating..." : "Create"}</button>
            </div>
          </form>
        </div>
      )}

      <MobileBottomNav
        active={active}
        setActive={navigateAdminSection}
        canAccessSection={(name) => canUseAdminArea(currentAdminUser, navPermissionMap[name])}
      />
      <ConfirmModal
        isOpen={confirmModalState.isOpen}
        title={confirmModalState.title}
        message={confirmModalState.message}
        confirmText={confirmModalState.confirmText}
        isDanger={confirmModalState.isDanger}
        onConfirm={confirmModalState.onConfirm}
        onClose={() => setConfirmModalState((prev) => ({ ...prev, isOpen: false }))}
      />

      <ProductEditorModal
        isOpen={showProductForm}
        editingProduct={editingProduct}
        productStatus={productStatus}
        setProductStatus={setProductStatus}
        productSaving={productSaving}
        closeProductForm={closeProductForm}
        addProduct={addProduct}
        detectedColorsHint={detectedColorsHint}
        setDetectedColorsHint={setDetectedColorsHint}
        selectedColors={selectedColors}
        setSelectedColors={setSelectedColors}
        colorHexMap={colorHexMap}
        setColorHexMap={setColorHexMap}
        productAiDetecting={productAiDetecting}
        productAiResult={productAiResult}
        onRunProductAiDetection={() => runJevProductDetection()}
        insertProductDetailsFormat={insertProductDetailsFormat}
        productDetailsEditorRef={productDetailsEditorRef}
        productMedia={productMedia}
        setProductMedia={setProductMedia}
        fileInputRef={fileInputRef}
        addProductFiles={addProductFiles}
        isDraggingMedia={isDraggingMedia}
        setIsDraggingMedia={setIsDraggingMedia}
        showUrlInput={showUrlInput}
        setShowUrlInput={setShowUrlInput}
        productImageUrl={productImageUrl}
        setProductImageUrl={setProductImageUrl}
        addProductImageUrl={addProductImageUrl}
        mediaError={mediaError}
        setMainCoverImage={setMainCoverImage}
        removeProductMedia={removeProductMedia}
        manufacturingEnabled={manufacturingEnabled}
        setShowPriceCalcModal={setShowPriceCalcModal}
        productPrice={productPrice}
        setProductPrice={setProductPrice}
        costPerItem={costPerItem}
        setCostPerItem={setCostPerItem}
        selectedSizes={selectedSizes}
        setSelectedSizes={setSelectedSizes}
        showExtendedSizes={showExtendedSizes}
        setShowExtendedSizes={setShowExtendedSizes}
        sizeSearch={sizeSearch}
        setSizeSearch={setSizeSearch}
        productCategory={productCategory}
        setProductCategory={setProductCategory}
        enableBottomOptions={enableBottomOptions}
        setEnableBottomOptions={setEnableBottomOptions}
        bottomOptions={bottomOptions}
        setBottomOptions={setBottomOptions}
        newBottomName={newBottomName}
        setNewBottomName={setNewBottomName}
        newBottomDelta={newBottomDelta}
        setNewBottomDelta={setNewBottomDelta}
        mainCategoryOptions={mainCategoryOptions}
        additionalCategories={additionalCategories}
        setAdditionalCategories={setAdditionalCategories}
        categoryPrices={categoryPrices}
        setCategoryPrices={setCategoryPrices}
        productSubcategoryOptions={productSubcategoryOptions}
        isNewProduct={isNewProduct}
        setIsNewProduct={setIsNewProduct}
        isBestsellerProduct={isBestsellerProduct}
        setIsBestsellerProduct={setIsBestsellerProduct}
      />
      {showPriceCalcModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(17, 20, 28, 0.52)",
            backdropFilter: "blur(4px)",
            zIndex: 100000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "20px",
          }}
          onClick={() => setShowPriceCalcModal(false)}
        >
          <div
            style={{
              background: "#ffffff",
              borderRadius: "16px",
              maxWidth: "1200px",
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "20px",
              boxShadow: "0 25px 60px rgba(0,0,0,0.3)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <ArticlePriceCalculator
              isOpenAsModal
              products={products}
              onClose={() => {
                setShowPriceCalcModal(false);
                setPriceCalcTargetProduct(null);
              }}
              initialProduct={priceCalcTargetProduct || editingProduct || (productPrice ? { name: "", price: productPrice, category: productCategory } : null)}
              onApplyToProduct={handleApplyCalculatorPricing}
            />
          </div>
        </div>
      )}
    </main>
  );
}

function FinancePanel({ currentAdminUser, initialTab = "" }) {
  return <FinanceWorkspace currentAdminUser={currentAdminUser} showTitle={true} initialTab={initialTab || "overview"} />;
}