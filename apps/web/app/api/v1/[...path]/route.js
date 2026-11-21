import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_INTERNAL_URL = (process.env.API_INTERNAL_URL || "http://127.0.0.1:4000").replace(/\/$/, "");

async function proxyRequest(request, context) {
  const params = await context.params;
  const pathSegments = Array.isArray(params?.path) ? params.path : [];
  const targetUrl = `${API_INTERNAL_URL}/api/v1/${pathSegments.join("/")}${request.nextUrl.search || ""}`;

  const forwardHeaders = new Headers();
  for (const [key, value] of request.headers.entries()) {
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "connection" || lower === "content-length" || lower === "transfer-encoding") {
      continue;
    }
    forwardHeaders.set(key, value);
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const bodyBuffer = hasBody ? Buffer.from(await request.arrayBuffer()) : undefined;

  let upstream;
  const maxAttempts = method === "GET" || method === "HEAD" ? 2 : 1;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      upstream = await fetch(targetUrl, {
        method,
        headers: forwardHeaders,
        body: bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer : undefined,
        redirect: "manual",
        cache: "no-store",
        signal: request.signal,
      });
      break;
    } catch (err) {
      if (request.signal?.aborted) {
        return new Response(null, { status: 499 });
      }
      lastErr = err;
      if (attempt === maxAttempts) {
        return NextResponse.json(
          { success: false, error: "Upstream API connection failed", code: "UPSTREAM_UNREACHABLE" },
          { status: 502 },
        );
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  if (!upstream) {
    return NextResponse.json(
      { success: false, error: lastErr?.message || "Upstream proxy error", code: "UPSTREAM_UNREACHABLE" },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  for (const [key, value] of upstream.headers.entries()) {
    const lower = key.toLowerCase();
    if (lower === "transfer-encoding" || lower === "connection" || lower === "content-encoding" || lower === "content-length" || lower === "set-cookie") {
      continue;
    }
    responseHeaders.set(key, value);
  }

  if ((upstream.headers.get("content-type") || "").includes("text/event-stream")) {
    responseHeaders.set("cache-control", "no-cache, no-transform");
    responseHeaders.set("x-accel-buffering", "no");
  }

  const cookies = typeof upstream.headers.getSetCookie === "function"
    ? upstream.headers.getSetCookie()
    : [];
  for (const c of cookies) {
    responseHeaders.append("set-cookie", c);
  }

  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export async function GET(request, context) {
  return proxyRequest(request, context);
}
export async function HEAD(request, context) {
  return proxyRequest(request, context);
}
export async function POST(request, context) {
  return proxyRequest(request, context);
}
export async function PUT(request, context) {
  return proxyRequest(request, context);
}
export async function PATCH(request, context) {
  return proxyRequest(request, context);
}
export async function DELETE(request, context) {
  return proxyRequest(request, context);
}
export async function OPTIONS(request, context) {
  return proxyRequest(request, context);
}
