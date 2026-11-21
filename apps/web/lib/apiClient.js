"use client";

let activeTenantHeaders = {
  workspaceId: "",
  storeId: "",
};

export function setActiveTenantHeaders({ workspaceId = "", storeId = "" }) {
  activeTenantHeaders = {
    workspaceId: String(workspaceId || ""),
    storeId: String(storeId || ""),
  };
}

export function getActiveTenantHeaders() {
  return { ...activeTenantHeaders };
}

function withTenantHeaders(init = {}) {
  const headers = new Headers(init.headers || {});
  if (activeTenantHeaders.workspaceId && !headers.has("X-Workspace-Id")) {
    headers.set("X-Workspace-Id", activeTenantHeaders.workspaceId);
  }
  if (activeTenantHeaders.storeId && !headers.has("X-Store-Id")) {
    headers.set("X-Store-Id", activeTenantHeaders.storeId);
  }
  return {
    credentials: "include",
    ...init,
    headers,
  };
}

/**
 * Safely extracts a human-readable error message from CommerceOS API or proxy JSON responses,
 * preventing `[object Object]` when structured `{ error: { message, code } }` objects are returned.
 */
export function extractApiError(payload, fallback = "Request failed.") {
  if (!payload) return fallback;
  if (typeof payload === "string") return payload.trim() || fallback;
  if (typeof payload.error === "string" && payload.error.trim()) return payload.error.trim();
  if (payload.error && typeof payload.error === "object") {
    if (typeof payload.error.message === "string" && payload.error.message.trim()) {
      return payload.error.message.trim();
    }
  }
  if (payload.details && typeof payload.details === "object") {
    if (typeof payload.details.message === "string" && payload.details.message.trim()) {
      return payload.details.message.trim();
    }
  }
  if (typeof payload.message === "string" && payload.message.trim()) return payload.message.trim();
  return fallback;
}

/**
 * Primary typed fetch client for CommerceOS `/api/v1/*` routes.
 * Automatically attaches active Workspace & Store isolation headers and credentials.
 */
export async function apiFetch(path, init = {}) {
  return window.fetch(path, withTenantHeaders(init));
}
