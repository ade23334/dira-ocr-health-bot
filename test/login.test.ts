import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.ts";

const PASSWORD = "local-test-password-2026";
const SESSION_SECRET = "local-test-session-secret-with-more-than-32-characters";

function memoryState() {
  const values = new Map<string, string>();
  return {
    async get(key: string) {
      return values.get(key) ?? null;
    },
    async put(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
  };
}

function testEnv() {
  return {
    SOURCE: "sample",
    UPTIME_URLS: "",
    DASHBOARD_USERNAME: "developer",
    DASHBOARD_PASSWORD: PASSWORD,
    DASHBOARD_SESSION_SECRET: SESSION_SECRET,
    STATE: memoryState(),
  };
}

function loginRequest(password = PASSWORD, next = "/dashboard?page=otps") {
  const body = new URLSearchParams({ username: "developer", password, next });
  return new Request("https://monitor.test/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://monitor.test",
      "CF-Connecting-IP": "192.0.2.10",
    },
    body,
  });
}

function cookiePair(response: Response): string {
  return response.headers.get("Set-Cookie")!.split(";", 1)[0]!;
}

test("unauthenticated dashboard requests redirect to the D2C login page", async () => {
  const response = await worker.fetch(new Request("https://monitor.test/dashboard?page=otps&day=2026-12-10"), testEnv());
  assert.equal(response.status, 302);
  const login = new URL(response.headers.get("Location")!);
  assert.equal(login.pathname, "/login");
  assert.equal(login.searchParams.get("next"), "/dashboard?page=otps&day=2026-12-10");
});

test("successful login sets a secure session cookie and grants dashboard access", async () => {
  const env = testEnv();
  const signedIn = await worker.fetch(loginRequest(), env);
  assert.equal(signedIn.status, 303);
  assert.equal(new URL(signedIn.headers.get("Location")!).pathname, "/dashboard");
  assert.equal(new URL(signedIn.headers.get("Location")!).searchParams.get("page"), "otps");
  const cookie = signedIn.headers.get("Set-Cookie")!;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=28800/);

  const dashboard = await worker.fetch(
    new Request(signedIn.headers.get("Location")!, { headers: { Cookie: cookiePair(signedIn) } }),
    env,
  );
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /OTP delivery/);
});

test("invalid passwords are generic and throttled after eight tries", async () => {
  const env = testEnv();
  let response: Response | undefined;
  for (let i = 0; i < 8; i++) response = await worker.fetch(loginRequest("wrong-password"), env);
  assert.equal(response!.status, 429);
  assert.match(await response!.text(), /Too many sign-in attempts/);

  response = await worker.fetch(loginRequest(), env);
  assert.equal(response.status, 429);
});

test("login rejects cross-origin posts and unsafe redirect targets", async () => {
  const env = testEnv();
  const crossOrigin = new Request("https://monitor.test/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.test" },
    body: new URLSearchParams({ username: "developer", password: PASSWORD }),
  });
  assert.equal((await worker.fetch(crossOrigin, env)).status, 403);

  const signedIn = await worker.fetch(loginRequest(PASSWORD, "https://evil.test"), env);
  assert.equal(new URL(signedIn.headers.get("Location")!).origin, "https://monitor.test");
  assert.equal(new URL(signedIn.headers.get("Location")!).pathname, "/dashboard");
});

test("sign out clears the session and prevents later dashboard access", async () => {
  const env = testEnv();
  const signedIn = await worker.fetch(loginRequest(), env);
  const signOut = await worker.fetch(new Request("https://monitor.test/logout", {
    method: "POST",
    headers: { Cookie: cookiePair(signedIn), Origin: "https://monitor.test" },
  }), env);
  assert.equal(signOut.status, 303);
  assert.match(signOut.headers.get("Set-Cookie")!, /Max-Age=0/);

  const dashboard = await worker.fetch(new Request("https://monitor.test/dashboard"), env);
  assert.equal(dashboard.status, 302);
});

test("login page omits internal configuration warnings when credentials are missing", async () => {
  const response = await worker.fetch(new Request("https://monitor.test/login"), { SOURCE: "sample" });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Username or email/);
  assert.doesNotMatch(html, /Sign-in is not configured/);
  assert.doesNotMatch(html, /Contact the system administrator/);
});
