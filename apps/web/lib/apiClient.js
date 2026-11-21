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
 * Primary typed fetch client for CommerceOS `/api/v1/*` routes.
 * Automatically attaches active Workspace & Store isolation headers and credentials.
 */
export async function apiFetch(path, init = {}) {
  return window.fetch(path, withTenantHeaders(init));
}
