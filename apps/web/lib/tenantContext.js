"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiFetch, setActiveTenantHeaders } from "./apiClient";

const TenantContext = createContext(null);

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

  const refreshContext = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/auth/me", { cache: "no-store" });
      if (!res.ok) {
        setAuthenticated(false);
        setUser(null);
        setActiveWorkspace(null);
        setActiveStore(null);
        setLoading(false);
        return;
      }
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
      setAuthenticated(false);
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
    const eventTypes = [
      "order.created",
      "order.updated",
      "inventory.updated",
      "courier.synced",
      "integration.synced",
    ];
    for (const evtType of eventTypes) {
      es.addEventListener(evtType, (ev) => {
        try {
          setLastRealtimeEvent(JSON.parse(ev.data));
        } catch {}
      });
    }
    es.onerror = () => setSseConnected(false);

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [authenticated, activeWorkspace?.id]);

  const switchWorkspace = useCallback(async (workspaceId) => {
    setActiveTenantHeaders({ workspaceId, storeId: "" });
    await apiFetch("/api/v1/auth/switch-context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, storeId: null }),
    });
    window.location.reload();
  }, []);

  const switchStore = useCallback(async (storeId) => {
    const nextStoreId = storeId === "all" ? null : storeId;
    setActiveTenantHeaders({
      workspaceId: activeWorkspace?.id || "",
      storeId: nextStoreId || "all",
    });
    await apiFetch("/api/v1/auth/switch-context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: activeWorkspace?.id, storeId: nextStoreId }),
    });
    window.location.reload();
  }, [activeWorkspace?.id]);

  const currencyCode = activeStore?.currencyCode || activeWorkspace?.defaultCurrency || "USD";

  const formatMoney = useCallback(
    (amount, overrideCurrency) => {
      const code = overrideCurrency || currencyCode;
      const num = Number(amount || 0);
      try {
        return new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: code,
          maximumFractionDigits: 0,
        }).format(Number.isFinite(num) ? num : 0);
      } catch {
        return `${code} ${Math.round(Number.isFinite(num) ? num : 0).toLocaleString()}`;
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
        workspaces,
        stores,
        currencyCode,
        formatMoney,
        sseConnected,
        lastRealtimeEvent,
        refreshContext,
        switchWorkspace,
        switchStore,
      }}
    >
      {children}
    </TenantContext.Provider>
  );
}

export function useTenant() {
  return useContext(TenantContext);
}
