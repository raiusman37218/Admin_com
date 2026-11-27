function parseArgs(argv) {
  const out = { baseUrl: "", requireHttps: false };
  for (const arg of argv) {
    if (arg.startsWith("--base-url=")) {
      out.baseUrl = arg.slice("--base-url=".length).trim();
    } else if (arg === "--require-https") {
      out.requireHttps = true;
    }
  }
  return out;
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 10_000) {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function assertOk(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function runCheck(name, fn) {
  const start = Date.now();
  await fn();
  console.log(`[PASS] ${name} (${Date.now() - start}ms)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawBase =
    args.baseUrl ||
    process.env.SMOKE_BASE_URL ||
    process.env.APP_BASE_URL ||
    "http://127.0.0.1:3000";
  const baseUrl = rawBase.replace(/\/+$/, "");

  const parsed = new URL(baseUrl);
  if (args.requireHttps && parsed.protocol !== "https:") {
    throw new Error(`HTTPS is required for production smoke tests (got ${baseUrl})`);
  }

  // 1. Web Liveness
  let webHeaders;
  await runCheck("GET /api/health returns 200 status=ok", async () => {
    const res = await fetchWithTimeout(`${baseUrl}/api/health`, { redirect: "manual" });
    assertOk(res.status === 200, `Expected HTTP 200, got ${res.status}`);
    webHeaders = res.headers;
    const json = await res.json();
    assertOk(json?.status === "ok", `Expected status='ok', got ${JSON.stringify(json)}`);
  });

  // 2. Security Headers
  await runCheck("Baseline security headers present (nosniff, X-Frame-Options, Referrer-Policy)", async () => {
    let h = webHeaders;
    if (!h?.get("x-content-type-options")) {
      const res = await fetchWithTimeout(`${baseUrl}/`, { redirect: "manual" });
      h = res.headers;
    }
    assertOk(
      (h.get("x-content-type-options") || "").toLowerCase() === "nosniff",
      `Missing x-content-type-options: nosniff (got ${h.get("x-content-type-options")})`,
    );
    assertOk(
      (h.get("x-frame-options") || "").toUpperCase() === "DENY",
      `Missing x-frame-options: DENY (got ${h.get("x-frame-options")})`,
    );
    assertOk(Boolean(h.get("referrer-policy")), "Missing referrer-policy header");
    if (args.requireHttps) {
      assertOk(
        Boolean(h.get("strict-transport-security")),
        "Missing Strict-Transport-Security header under --require-https",
      );
    }
  });

  // 3. API Health Probe
  await runCheck("GET /api/v1/health returns 200 status=ok", async () => {
    const res = await fetchWithTimeout(`${baseUrl}/api/v1/health`);
    assertOk(res.status === 200, `Expected HTTP 200, got ${res.status}`);
    const json = await res.json();
    assertOk(json?.status === "ok", `Expected status='ok', got ${JSON.stringify(json)}`);
  });

  // 4. API Readiness Probe
  await runCheck("GET /api/v1/health/ready returns 200 status=ready", async () => {
    const res = await fetchWithTimeout(`${baseUrl}/api/v1/health/ready`);
    assertOk(res.status === 200, `Expected HTTP 200, got ${res.status}`);
    const json = await res.json();
    assertOk(json?.status === "ready", `Expected status='ready', got ${JSON.stringify(json)}`);
  });

  // 5. Unauthenticated protected route must reject with 401
  await runCheck("Unauthenticated GET /api/v1/orders returns 401", async () => {
    const res = await fetchWithTimeout(`${baseUrl}/api/v1/orders`);
    assertOk(res.status === 401, `Expected HTTP 401, got ${res.status}`);
  });

  // 6. Cross-origin CSRF protection must reject forged Origin with 403
  await runCheck("Cross-origin POST /api/v1/auth/logout with evil Origin returns 403", async () => {
    const res = await fetchWithTimeout(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        Origin: "https://evil.invalid",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assertOk(res.status === 403, `Expected HTTP 403, got ${res.status}`);
  });

  // 7. Optional Authenticated System Health & SSE Check
  const smokeApiKey = String(process.env.SMOKE_API_KEY || "").trim();
  const smokeEmail = String(process.env.SMOKE_EMAIL || "").trim();
  const smokePassword = String(process.env.SMOKE_PASSWORD || "").trim();

  if (smokeApiKey || (smokeEmail && smokePassword)) {
    const authHeaders = {};
    if (smokeApiKey) {
      authHeaders.Authorization = `Bearer ${smokeApiKey}`;
    } else {
      await runCheck("Smoke user login succeeds", async () => {
        const loginRes = await fetchWithTimeout(`${baseUrl}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: `${parsed.protocol}//${parsed.host}`,
          },
          body: JSON.stringify({ email: smokeEmail, password: smokePassword }),
        });
        assertOk(loginRes.status === 200, `Expected 200 on login, got ${loginRes.status}`);
        const loginJson = await loginRes.json();
        assertOk(
          !loginJson?.requires2fa,
          "Smoke account requires 2FA — set SMOKE_API_KEY instead of SMOKE_EMAIL/SMOKE_PASSWORD",
        );
        const setCookies =
          typeof loginRes.headers.getSetCookie === "function" ? loginRes.headers.getSetCookie() : [];
        const sessionCookie = setCookies.find((c) => c.startsWith("commerce_os_session="));
        assertOk(Boolean(sessionCookie), "Login did not issue commerce_os_session cookie");
        authHeaders.Cookie = sessionCookie.split(";")[0];
      });
    }

    await runCheck("GET /api/v1/system-health verifies PostgreSQL & RLS", async () => {
      const sysRes = await fetchWithTimeout(`${baseUrl}/api/v1/system-health`, {
        headers: authHeaders,
      });
      assertOk(sysRes.status === 200, `Expected 200 on system-health, got ${sysRes.status}`);
      const sys = await sysRes.json();
      assertOk(sys?.services?.postgresql?.ok === true, "PostgreSQL check failed in system-health");
      assertOk(
        sys?.security?.rowLevelSecurity === "enforced",
        `Expected RLS enforced, got ${sys?.security?.rowLevelSecurity}`,
      );
    });

    await runCheck("GET /api/v1/stream opens unbuffered SSE stream", async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 5000);
      try {
        const res = await fetch(`${baseUrl}/api/v1/stream`, {
          headers: authHeaders,
          signal: ac.signal,
        });
        assertOk(res.status === 200, `Expected 200 on /api/v1/stream, got ${res.status}`);
        const ct = res.headers.get("content-type") || "";
        assertOk(ct.includes("text/event-stream"), `Expected text/event-stream, got ${ct}`);
        assertOk(
          res.headers.get("x-accel-buffering") === "no",
          `Expected X-Accel-Buffering: no, got ${res.headers.get("x-accel-buffering")}`,
        );
      } finally {
        clearTimeout(timer);
        ac.abort();
      }
    });
  }

  console.log("\nAll smoke tests passed.");
}

main().catch((err) => {
  console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
