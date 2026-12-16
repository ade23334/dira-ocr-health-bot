import type { Env } from "./config.ts";

const SESSION_COOKIE = "d2c_dashboard";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_SECONDS = 15 * 60;
export const MAX_LOGIN_ATTEMPTS = 8;

const encoder = new TextEncoder();

function secret(value: string | undefined): string {
  return (value ?? "").replace(/^\uFEFF/, "").replace(/[\r\n]+$/, "");
}

export function dashboardAuthConfigured(env: Env): boolean {
  return Boolean(
    secret(env.DASHBOARD_USERNAME).trim() &&
    secret(env.DASHBOARD_PASSWORD).length >= 16 &&
    secret(env.DASHBOARD_SESSION_SECRET).length >= 32,
  );
}

async function constantTimeEqual(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ right[i]!;
  return diff === 0;
}

export async function verifyDashboardCredentials(env: Env, username: string, password: string): Promise<boolean> {
  if (!dashboardAuthConfigured(env)) return false;
  const expectedUsername = secret(env.DASHBOARD_USERNAME).trim().toLowerCase();
  const expectedPassword = secret(env.DASHBOARD_PASSWORD);
  const [userMatches, passwordMatches] = await Promise.all([
    constantTimeEqual(username.trim().toLowerCase(), expectedUsername),
    constantTimeEqual(password, expectedPassword),
  ]);
  return userMatches && passwordMatches;
}

function sessionPayload(username: string, issuedAt: number): string {
  return `d2c-dashboard\n${username.trim().toLowerCase()}\n${issuedAt}`;
}

async function sessionKey(env: Env): Promise<CryptoKey> {
  const key = secret(env.DASHBOARD_SESSION_SECRET);
  return crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array | null {
  if (!/^[\da-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function sessionValue(request: Request): string | null {
  const prefix = `${SESSION_COOKIE}=`;
  const pair = (request.headers.get("Cookie") ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return pair ? pair.slice(prefix.length) : null;
}

export async function hasDashboardSession(request: Request, env: Env, now = Date.now()): Promise<boolean> {
  if (!dashboardAuthConfigured(env)) return false;
  const value = sessionValue(request);
  if (!value) return false;
  const [issuedAtText, signature, ...rest] = value.split(".");
  if (!issuedAtText || !signature || rest.length) return false;
  const issuedAt = Number(issuedAtText);
  const currentTime = Math.floor(now / 1000);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > currentTime + 60 || currentTime - issuedAt >= SESSION_TTL_SECONDS) return false;
  const signatureBytes = fromHex(signature);
  if (!signatureBytes) return false;
  const username = secret(env.DASHBOARD_USERNAME).trim().toLowerCase();
  return crypto.subtle.verify("HMAC", await sessionKey(env), signatureBytes, encoder.encode(sessionPayload(username, issuedAt)));
}

export async function createDashboardCookie(env: Env, secure: boolean, now = Date.now()): Promise<string> {
  const issuedAt = Math.floor(now / 1000);
  const username = secret(env.DASHBOARD_USERNAME).trim().toLowerCase();
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(env), encoder.encode(sessionPayload(username, issuedAt)));
  return `${SESSION_COOKIE}=${issuedAt}.${toHex(new Uint8Array(signature))}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function clearDashboardCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function loginState(env: Env): KVNamespace {
  if (!env.STATE) throw new Error("Dashboard login requires the STATE KV binding for attempt throttling");
  return env.STATE;
}

export async function loginAttemptKey(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(ip));
  return `dashboard-login:${toHex(new Uint8Array(digest))}`;
}

function validAttemptCount(raw: string): { count: number; startedAt: number } {
  const parsed = JSON.parse(raw) as { count?: unknown; startedAt?: unknown };
  if (!Number.isSafeInteger(parsed.count) || !Number.isSafeInteger(parsed.startedAt) || (parsed.count as number) < 0) {
    throw new Error("Invalid dashboard login throttle state");
  }
  return { count: parsed.count as number, startedAt: parsed.startedAt as number };
}

export async function getLoginAttempts(env: Env, key: string, now = Date.now()): Promise<number> {
  const raw = await loginState(env).get(key);
  if (!raw) return 0;
  const state = validAttemptCount(raw);
  if (Math.floor(now / 1000) - state.startedAt >= LOGIN_WINDOW_SECONDS) {
    await loginState(env).delete(key);
    return 0;
  }
  return state.count;
}

export async function recordLoginFailure(env: Env, key: string, now = Date.now()): Promise<number> {
  const store = loginState(env);
  const raw = await store.get(key);
  const currentTime = Math.floor(now / 1000);
  const previous = raw ? validAttemptCount(raw) : null;
  const withinWindow = previous && currentTime - previous.startedAt < LOGIN_WINDOW_SECONDS;
  const startedAt = withinWindow ? previous.startedAt : currentTime;
  const count = withinWindow ? previous.count + 1 : 1;
  await store.put(key, JSON.stringify({ count, startedAt }), { expirationTtl: LOGIN_WINDOW_SECONDS });
  return count;
}

export async function clearLoginFailures(env: Env, key: string): Promise<void> {
  await loginState(env).delete(key);
}
