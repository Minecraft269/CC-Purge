// Local dashboard authentication. Each role has its own user-only key file;
// browsers receive only a random HttpOnly SameSite=Strict session cookie.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const ADMIN_COOKIE = "cc_purge_admin";
export const ADMIN_TOKEN_FILE = "dashboard-admin.key";
export const ROLE_TOKEN_FILES = Object.freeze({
  admin: "dashboard-admin.key",
  operator: "dashboard-operator.key",
  viewer: "dashboard-viewer.key"
});
export const ROLE_PERMISSIONS = Object.freeze({
  admin: Object.freeze(["readAdmin", "writeConfig", "writeRelay", "writeBackup", "writeSkills", "doctor", "restart", "readCapture", "writeCapture"]),
  operator: Object.freeze(["readAdmin", "writeConfig", "writeRelay", "writeBackup", "writeSkills", "doctor"]),
  viewer: Object.freeze(["readAdmin"])
});
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export function roleTokenPath(stateRoot, role = "admin") {
  const file = ROLE_TOKEN_FILES[role];
  if (!file) throw new Error(`unknown dashboard role: ${role}`);
  return path.join(stateRoot, file);
}

export function adminTokenPath(stateRoot) {
  return roleTokenPath(stateRoot, "admin");
}

export function readRoleToken(stateRoot, role = "admin") {
  if (!stateRoot) return "";
  try {
    const token = fs.readFileSync(roleTokenPath(stateRoot, role), "utf8").trim();
    return token.length >= 32 ? token : "";
  } catch { return ""; }
}

export function readAdminToken(stateRoot) {
  return readRoleToken(stateRoot, "admin");
}

function writeRoleToken(stateRoot, role, token) {
  const target = roleTokenPath(stateRoot, role);
  fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, `${token}\n`, { mode: 0o600 });
  try { fs.chmodSync(target, 0o600); } catch { /* best effort on Windows */ }
  return token;
}

export function ensureRoleToken(stateRoot, role = "admin") {
  if (!stateRoot) return "";
  const existing = readRoleToken(stateRoot, role);
  if (existing) return existing;
  return writeRoleToken(stateRoot, role, randomBytes(32).toString("base64url"));
}

export function ensureAdminToken(stateRoot) {
  return ensureRoleToken(stateRoot, "admin");
}

export function rotateRoleToken(stateRoot, role = "admin") {
  if (!stateRoot) throw new Error("state root is required to rotate an administrator key");
  if (!ROLE_PERMISSIONS[role]) throw new Error(`unknown dashboard role: ${role}`);
  return writeRoleToken(stateRoot, role, randomBytes(32).toString("base64url"));
}

export function rotateAdminToken(stateRoot) {
  return rotateRoleToken(stateRoot, "admin");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function tokenFingerprint(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex").slice(0, 24);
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
    try {
      for (const role of Object.keys(ROLE_PERMISSIONS)) ensureRoleToken(stateRoot, role);
    } catch { /* endpoints report unavailable below */ }
  }
  const sessions = new Map();
  const purge = () => {
    const current = now();
    for (const [id, session] of sessions) if (!session || session.expiry <= current) sessions.delete(id);
  };
  const sessionFor = (req) => {
    if (!stateRoot) return null;
    purge();
    const sid = parseCookies(req?.headers?.cookie)?.[ADMIN_COOKIE];
    const session = sid ? sessions.get(sid) : null;
    if (!session || session.expiry <= now()) return null;
    const expected = readRoleToken(stateRoot, session.role);
    if (!expected || session.fingerprint !== tokenFingerprint(expected)) return null;
    return { role: session.role, permissions: [...ROLE_PERMISSIONS[session.role]] };
  };
  return {
    available: Boolean(stateRoot) && Boolean(readAdminToken(stateRoot)),
    login(candidate) {
      if (!stateRoot) return null;
      for (const role of Object.keys(ROLE_PERMISSIONS)) {
        const expected = readRoleToken(stateRoot, role);
        if (!expected || !safeEqual(candidate, expected)) continue;
        purge();
        const sid = randomBytes(32).toString("base64url");
        sessions.set(sid, { expiry: now() + ttlMs, fingerprint: tokenFingerprint(expected), role });
        return { sid, role, permissions: [...ROLE_PERMISSIONS[role]] };
      }
      return null;
    },
    session(req) {
      return sessionFor(req);
    },
    verify(req) {
      return Boolean(sessionFor(req));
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
