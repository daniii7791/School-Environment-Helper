// Access-code sign-in with an HMAC-signed session cookie.
// Cookie value: <role>.<fingerprint>.<expiresAtSeconds>.<signature>
//   role: "u" (regular code) or "a" (admin code)
//   fingerprint: derived from the code that was used, so removing or changing
//   a code signs out only the people who used it.
import { listCodes } from "./codes.js";

export const COOKIE_NAME = "hr_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30; // 30 days
const MIN_ADMIN_CODE = 8;

const enc = new TextEncoder();
const keyCache = new Map();

async function hmacHex(secret, message) {
  let key = keyCache.get(secret);
  if (!key) {
    key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keyCache.set(secret, key);
  }
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function requireSecret(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
    throw new Error("SESSION_SECRET is missing or too short (use 16+ random characters).");
  }
  return env.SESSION_SECRET;
}

const fingerprint = async (secret, code) => (await hmacHex(secret, "code:" + code)).slice(0, 20);

function adminCode(env) {
  const code = (env.ADMIN_CODE || "").trim();
  if (code && code.length < MIN_ADMIN_CODE) {
    console.error(`ADMIN_CODE is shorter than ${MIN_ADMIN_CODE} characters, so admin sign-in is turned off.`);
    return "";
  }
  return code;
}

/**
 * Checks a submitted code.
 * Returns { role: "a", fp } for the admin code, { role: "u", fp, id } for a regular code, or null.
 */
export async function checkCode(env, submitted) {
  const secret = requireSecret(env);
  if (typeof submitted !== "string" || !submitted.trim()) return null;
  const fp = await fingerprint(secret, submitted.trim());

  const admin = adminCode(env);
  if (admin && safeEqual(fp, await fingerprint(secret, admin))) return { role: "a", fp };

  for (const c of await listCodes(env)) {
    if (safeEqual(fp, await fingerprint(secret, c.code))) return { role: "u", fp, id: c.id };
  }
  return null;
}

export async function createSessionCookie(env, { role, fp }) {
  const secret = requireSecret(env);
  const exp = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const payload = `${role}.${fp}.${exp}`;
  const sig = await hmacHex(secret, "session:" + payload);
  return `${COOKIE_NAME}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/**
 * Returns { admin: boolean, fp } for a valid, unexpired session whose code still
 * exists, or null.
 */
export async function getSession(env, request) {
  const value = readCookie(request, COOKIE_NAME);
  if (!value) return null;
  const [role, fp, expStr, sig] = value.split(".");
  if (!role || !fp || !expStr || !sig) return null;

  const secret = requireSecret(env);
  const expected = await hmacHex(secret, `session:${role}.${fp}.${expStr}`);
  if (!safeEqual(sig, expected)) return null;
  if (Number(expStr) < Date.now() / 1000) return null;

  if (role === "a") {
    const admin = adminCode(env);
    return admin && safeEqual(fp, await fingerprint(secret, admin)) ? { admin: true, fp } : null;
  }
  if (role === "u") {
    for (const c of await listCodes(env)) {
      if (safeEqual(fp, await fingerprint(secret, c.code))) return { admin: false, fp };
    }
  }
  return null; // code removed or changed -> signed out
}
