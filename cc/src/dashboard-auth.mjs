// Local dashboard administrator authentication. The key lives in a user-only
// state file; browsers receive only a random HttpOnly SameSite=Strict session.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";

export const ADMIN_COOKIE = "cc_purge_admin";
export const ADMIN_TOKEN_FILE = "dashboard-admin.key";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export function adminTokenPath(stateRoot) {
  return path.join(stateRoot, ADMIN_TOKEN_FILE);
}

export function readAdminToken(stateRoot) {
  if (!stateRoot) return "";
  try {
    const token = fs.readFileSync(adminTokenPath(stateRoot), "utf8").trim();
    return token.length >= 32 ? token : "";
  } catch { return ""; }
}

export function ensureAdminToken(stateRoot) {
  if (!stateRoot) return "";
  const existing = readAdminToken(stateRoot);
  if (existing) return existing;
  const token = randomBytes(32).toString("base64url");
  fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(adminTokenPath(stateRoot), `${token}\n`, { mode: 0o600 });
  try { fs.chmodSync(adminTokenPath(stateRoot), 0o600); } catch { /* best effort on Windows */ }
  return token;
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

export function createDashboardAuth({ stateRoot = null, ttlMs = SESSION_TTL_MS, now = () => Date.now() } = {}) {
  if (stateRoot) {
    try { ensureAdminToken(stateRoot); } catch { /* endpoints report unavailable below */ }
  }
  const sessions = new Map();
  const purge = () => {
    const current = now();
    for (const [id, expiry] of sessions) if (expiry <= current) sessions.delete(id);
  };
  return {
    available: Boolean(stateRoot) && Boolean(readAdminToken(stateRoot)),
    login(candidate) {
      if (!stateRoot) return null;
      const expected = readAdminToken(stateRoot);
      if (!expected || !safeEqual(candidate, expected)) return null;
      purge();
      const sid = randomBytes(32).toString("base64url");
      sessions.set(sid, now() + ttlMs);
      return sid;
    },
    verify(req) {
      if (!this.available) return false;
      purge();
      const sid = parseCookies(req?.headers?.cookie)?.[ADMIN_COOKIE];
      return Boolean(sid && sessions.has(sid) && sessions.get(sid) > now());
    },
    logout(req) {
      const sid = parseCookies(req?.headers?.cookie)?.[ADMIN_COOKIE];
      if (sid) sessions.delete(sid);
    },
    cookieHeader(sid) {
      return `${ADMIN_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/__cc_purge; Max-Age=${Math.floor(ttlMs / 1000)}`;
    },
    clearCookieHeader() {
      return `${ADMIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/__cc_purge; Max-Age=0`;
    }
  };
}
