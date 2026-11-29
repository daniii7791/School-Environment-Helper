// The whole app as one function: (Request, env) -> Response.
// Used by both the AWS Lambda entry (lambda.mjs) and the local dev server (dev-server.mjs).
import { readdirSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { checkCode, createSessionCookie, clearSessionCookie, getSession } from "./auth.js";
import { listCodes, addCode, updateCode, deleteCode, recordSignIn, storageInfo, CodeError } from "./codes.js";
import { handleChat } from "./chat.js";
import { imageQuota } from "./images.js";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

// Pages and assets anyone can load without signing in.
const PUBLIC_PATHS = new Set(["/login", "/login.html", "/login.js", "/styles.css", "/icon.svg", "/api/login"]);

/** Reads every file in public/ once at startup. Only these exact paths are ever served. */
export function loadStaticFiles(dir) {
  const files = new Map();
  for (const name of readdirSync(dir)) {
    const type = TYPES[extname(name)];
    if (type) files.set("/" + name, { body: readFileSync(join(dir, name)), type });
  }
  files.set("/", files.get("/index.html"));
  files.set("/login", files.get("/login.html"));
  return files;
}

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new CodeError("Bad request.");
  }
}

async function login(request, env) {
  const { code } = await readJson(request);
  const match = await checkCode(env, code);
  if (!match) {
    await new Promise((r) => setTimeout(r, 800)); // makes guessing codes slow
    return json({ error: "That code didn't work." }, 401);
  }
  if (match.id) await recordSignIn(env, match.id);
  return json({ ok: true }, 200, { "Set-Cookie": await createSessionCookie(env, match) });
}

// ---- Admin: manage access codes ----
async function admin(request, env, path, method) {
  if (path === "/api/admin/codes" && method === "GET") {
    return json({ codes: await listCodes(env, { fresh: true }), storage: storageInfo(env) });
  }
  if (path === "/api/admin/codes" && method === "POST") {
    const body = await readJson(request);
    return json({ code: await addCode(env, body) }, 201);
  }
  const m = path.match(/^\/api\/admin\/codes\/([\w-]{1,64})$/);
  if (m && method === "PATCH") {
    const body = await readJson(request);
    return json({ code: await updateCode(env, m[1], body) });
  }
  if (m && method === "DELETE") {
    await deleteCode(env, m[1]);
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}

export async function handle(request, env, staticFiles) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // When deployed, only accept requests that came through CloudFront.
  if (env.ORIGIN_SECRET && request.headers.get("x-origin-secret") !== env.ORIGIN_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  try {
    let session = null;
    if (!PUBLIC_PATHS.has(path)) {
      session = await getSession(env, request);
      if (!session) {
        if (path.startsWith("/api/")) return json({ error: "Not signed in" }, 401);
        return new Response(null, { status: 302, headers: { Location: "/login" } });
      }
    }

    if (path === "/api/login" && method === "POST") return await login(request, env);
    if (path === "/api/logout" && method === "POST") return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
    if (path === "/api/me" && method === "GET") return json({ admin: session.admin });
    if (path === "/api/chat" && method === "POST") return await handleChat(request, env, session);
    if (path === "/api/chat/images" && method === "GET") return json(await imageQuota(env, session.fp));
    if (path.startsWith("/api/admin/")) {
      if (!session.admin) return json({ error: "Admins only." }, 403);
      return await admin(request, env, path, method);
    }
    if (path.startsWith("/api/")) return json({ error: "Not found" }, 404);
  } catch (err) {
    if (err instanceof CodeError) return json({ error: err.message }, err.status);
    console.error(err);
    return new Response("Server misconfigured: " + err.message, { status: 500 });
  }

  const file = staticFiles.get(path);
  if (file && (method === "GET" || method === "HEAD")) {
    return new Response(method === "HEAD" ? null : file.body, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
      },
    });
  }
  return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
}
