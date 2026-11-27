"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiFetch, extractApiError, setActiveTenantHeaders } from "./apiClient";

const TenantContext = createContext(null);

const REALTIME_EVENT_TYPES = [
  "order.created",
  "order.updated",
  "order.deleted",
  "catalog.updated",
  "inventory.updated",
  "courier.synced",
  "settlement.synced",
  "integration.synced",
  "pixel.event",
  "notification.created",
];

export function TenantProvider({ children }) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [activeWorkspace, setActiveWorkspace] = useState(null);
  const [activeStore, setActiveStore] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [stores, setStores] = useState([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [lastRealtimeEvent, setLastRealtimeEvent] = useState(null);
  const [switchError, setSwitchError] = useState("");
  const [apiOffline, setApiOffline] = useState(false);
  const listenersRef = useRef(new Set());
  const eventSeqRef = useRef(0);

  const subscribeRealtime = useCallback((listener) => {
    if (typeof listener !== "function") return () => {};
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const refreshContext = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/auth/me", { cache: "no-store" });
      if (!res.ok) {
        setApiOffline(res.status >= 502);
        setAuthenticated(false);
        setUser(null);
        setActiveWorkspace(null);
        setActiveStore(null);
        setActiveTenantHeaders({ workspaceId: "", storeId: "" });
        setLoading(false);
        return;
      }
      setApiOffline(false);
      const data = await res.json();
      setAuthenticated(Boolean(data.authenticated));
      setUser(data.user || null);
      setActiveWorkspace(data.activeWorkspace || null);
      setActiveStore(data.activeStore || null);
      setWorkspaces(Array.isArray(data.workspaces) ? data.workspaces : []);
      setStores(Array.isArray(data.stores) ? data.stores : []);
      const resolvedCurrency =
        data.activeStore?.currencyCode || data.activeWorkspace?.defaultCurrency || "USD";
      if (typeof window !== "undefined") {
        window.__COMMERCEOS_CURRENCY__ = resolvedCurrency;
        window.__COMMERCEOS_WORKSPACE_NAME__ = data.activeWorkspace?.name || "CommerceOS";
      }
      setActiveTenantHeaders({
        workspaceId: data.activeWorkspace?.id || "",
        storeId: data.activeStore?.id || "",
      });
    } catch {
      setApiOffline(true);
      setAuthenticated(false);
      setActiveTenantHeaders({ workspaceId: "", storeId: "" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshContext();
  }, [refreshContext]);

  // Real-time Server-Sent Events (SSE) subscription replacing legacy setInterval polling
  useEffect(() => {
    if (!authenticated || !activeWorkspace?.id) {
      setSseConnected(false);
      return undefined;
    }

    const es = new EventSource("/api/v1/stream", { withCredentials: true });
    es.addEventListener("connected", () => setSseConnected(true));
    for (const evtType of REALTIME_EVENT_TYPES) {
      es.addEventListener(evtType, (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          eventSeqRef.current += 1;
          const enriched = {
            ...parsed,
            type: parsed?.type || evtType,
            _seq: eventSeqRef.current,
          };
          setLastRealtimeEvent(enriched);
          for (const listener of listenersRef.current) {
            try {
              listener(enriched);
            } catch {}
          }
        } catch {}
      });
    }
    es.onerror = () => setSseConnected(false);

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [authenticated, activeWorkspace?.id]);

  const switchWorkspace = useCallback(async (workspaceId, options = {}) => {
    const prevWorkspaceId = activeWorkspace?.id || "";
    const prevStoreId = activeStore?.id || "";
    setSwitchError("");
    setActiveTenantHeaders({ workspaceId, storeId: "" });
    try {
      const res = await apiFetch("/api/v1/auth/switch-context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, storeId: null }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setActiveTenantHeaders({ workspaceId: prevWorkspaceId, storeId: prevStoreId });
        setSwitchError(extractApiError(body, "Unable to switch workspace."));
        return false;
      }
      if (options.redirectTo) {
        window.location.href = options.redirectTo;
      } else if (options.reload !== false) {
        window.location.reload();
      }
      return true;
    } catch (err) {
      setActiveTenantHeaders({ workspaceId: prevWorkspaceId, storeId: prevStoreId });
      setSwitchError(err?.message || "Unable to switch workspace.");
      return false;
    }
  }, [activeWorkspace?.id, activeStore?.id]);

  const switchStore = useCallback(async (storeId) => {
    const prevWorkspaceId = activeWorkspace?.id || "";
    const prevStoreId = activeStore?.id || "";
    const nextStoreId = storeId === "all" ? null : storeId;
    setSwitchError("");
    setActiveTenantHeaders({
      workspaceId: prevWorkspaceId,
      storeId: nextStoreId || "all",
    });
    try {
      const res = await apiFetch("/api/v1/auth/switch-context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: activeWorkspace?.id, storeId: nextStoreId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setActiveTenantHeaders({ workspaceId: prevWorkspaceId, storeId: prevStoreId });
        setSwitchError(extractApiError(body, "Unable to switch store."));
        return false;
      }
      window.location.reload();
      return true;
    } catch (err) {
      setActiveTenantHeaders({ workspaceId: prevWorkspaceId, storeId: prevStoreId });
      setSwitchError(err?.message || "Unable to switch store.");
      return false;
    }
  }, [activeWorkspace?.id, activeStore?.id]);

  const currencyCode = activeStore?.currencyCode || activeWorkspace?.defaultCurrency || "USD";

  const formatMoney = useCallback(
    (amount, overrideCurrency) => {
      const code = overrideCurrency || currencyCode;
      const num = Number(amount || 0);
      const safeNum = Number.isFinite(num) ? num : 0;
      const hasFraction = Math.abs(safeNum - Math.trunc(safeNum)) >= 0.005;
      try {
        return new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: code,
          minimumFractionDigits: hasFraction ? 2 : 0,
          maximumFractionDigits: 2,
        }).format(safeNum);
      } catch {
        return `${code} ${safeNum.toLocaleString("en-US", {
          minimumFractionDigits: hasFraction ? 2 : 0,
          maximumFractionDigits: 2,
        })}`;
      }
    },
    [currencyCode],
  );

  return (
    <TenantContext.Provider
      value={{
        loading,
        authenticated,
        user,
        activeWorkspace,
        activeStore,
        activeStoreId: activeStore?.id || "all",
        workspaces,
        stores,
        currencyCode,
        formatMoney,
        sseConnected,
        lastRealtimeEvent,
        switchError,
        apiOffline,
        refreshContext,
        refreshTenant: refreshContext,
        switchWorkspace,
        switchStore,
        subscribeRealtime,
      }}
    >
      {children}
    </TenantContext.Provider>
  );
}

export function useTenant() {
  return useContext(TenantContext);
}
