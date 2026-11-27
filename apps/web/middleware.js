import { NextResponse } from "next/server";

const RESERVED_PREFIXES = [
  "/api",
  "/_next",
  "/favicon",
  "/brand-mark",
  "/login",
  "/signup",
  "/workspace",
  "/admin",
  "/dashboard",
  "/orders",
  "/products",
  "/categories",
  "/inventory",
  "/customers",
  "/finances",
  "/shipping",
  "/couriers",
  "/courier-ops",
  "/analytics",
  "/events",
  "/plugins",
  "/settings",
  "/platform",
  "/calculator",
  "/store",
  "/pay",
  "/track",
  "/returns",
  "/invite",
];

function isPlatformHost(host) {
  const clean = String(host || "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  if (!clean) return true;
  if (
    clean === "localhost" ||
    clean === "127.0.0.1" ||
    clean.endsWith(".localhost") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(clean)
  ) {
    return true;
  }
  const configured = String(process.env.NEXT_PUBLIC_PLATFORM_HOST || "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  if (configured && (clean === configured || clean === `www.${configured}`)) {
    return true;
  }
  return false;
}

export async function middleware(request) {
  const host = request.headers.get("host") || "";
  if (isPlatformHost(host)) {
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;
  if (RESERVED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return NextResponse.next();
  }

  // Only rewrite custom-domain root requests to the brand's hosted storefront
  if (pathname === "/" || pathname === "") {
    try {
      const apiBase = process.env.API_INTERNAL_URL || "http://127.0.0.1:4000";
      const res = await fetch(
        `${apiBase}/api/v1/public/resolve-host?host=${encodeURIComponent(host)}`,
        {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(2500),
        },
      );
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data?.resolved && data?.storeSlug) {
          const rewriteUrl = request.nextUrl.clone();
          rewriteUrl.pathname = `/store/${data.storeSlug}`;
          return NextResponse.rewrite(rewriteUrl);
        }
      }
    } catch {
      // Fall through gracefully if custom domain lookup times out
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
