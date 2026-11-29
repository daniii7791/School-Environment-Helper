// Access-code storage.
// - On AWS: a DynamoDB table (env CODES_TABLE), partition key "id" (String).
// - Locally: a JSON file (env DEV_CODES_FILE, set by the dev server).
// - Neither set: the ACCESS_CODES environment variable, read-only.
// Each code: { id, code, label, createdAt, lastUsedAt }.
// On first use, codes from ACCESS_CODES are copied into the table once.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomInt, randomUUID } from "node:crypto";
import { USAGE_PREFIX } from "./images.js";

const CACHE_MS = 60_000; // how quickly a removed code stops working on other servers
const MAX_CODES = 100;
const META_ID = "_meta";

export class CodeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const envCodes = (env) =>
  (env.ACCESS_CODES || "").split(",").map((c) => c.trim()).filter(Boolean);
const nowIso = () => new Date().toISOString();

// ---------------- Backends ----------------
class EnvStore {
  readonly = true;
  kind = "env";
  constructor(env) {
    this.env = env;
  }
  async all() {
    return envCodes(this.env).map((code, i) => ({ id: `env${i}`, code, label: "From ACCESS_CODES", createdAt: null, lastUsedAt: null }));
  }
}

class FileStore {
  readonly = false;
  kind = "file";
  constructor(path) {
    this.path = path;
  }
  read() {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : { seeded: false, codes: [] };
  }
  write(data) {
    writeFileSync(this.path, JSON.stringify(data, null, 2));
  }
  async all() {
    return this.read().codes;
  }
  async put(item) {
    const data = this.read();
    const i = data.codes.findIndex((c) => c.id === item.id);
    if (i >= 0) data.codes[i] = item;
    else data.codes.push(item);
    this.write(data);
  }
  async remove(id) {
    const data = this.read();
    data.codes = data.codes.filter((c) => c.id !== id);
    this.write(data);
  }
  async isSeeded() {
    return this.read().seeded;
  }
  async markSeeded() {
    const data = this.read();
    data.seeded = true;
    this.write(data);
  }
}

class DynamoStore {
  readonly = false;
  kind = "dynamodb";
  constructor(table) {
    this.table = table;
  }
  async client() {
    if (!this.doc) {
      const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
      this.lib = await import("@aws-sdk/lib-dynamodb");
      this.doc = this.lib.DynamoDBDocumentClient.from(new DynamoDBClient({}));
    }
    return this.doc;
  }
  async all() {
    const doc = await this.client();
    const items = [];
    let ExclusiveStartKey;
    do {
      const res = await doc.send(new this.lib.ScanCommand({ TableName: this.table, ExclusiveStartKey }));
      items.push(...(res.Items || []));
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    // The same table also holds image-upload counts (see images.js); those aren't codes.
    return items.filter((i) => i.id !== META_ID && !String(i.id).startsWith(USAGE_PREFIX));
  }
  async put(item) {
    const doc = await this.client();
    await doc.send(new this.lib.PutCommand({ TableName: this.table, Item: item }));
  }
  async remove(id) {
    const doc = await this.client();
    await doc.send(new this.lib.DeleteCommand({ TableName: this.table, Key: { id } }));
  }
  async isSeeded() {
    const doc = await this.client();
    const res = await doc.send(new this.lib.GetCommand({ TableName: this.table, Key: { id: META_ID } }));
    return Boolean(res.Item);
  }
  async markSeeded() {
    await this.put({ id: META_ID, seeded: true, at: nowIso() });
  }
}

let store = null;
let storeKey = "";
function getStore(env) {
  const key = `${env.CODES_TABLE || ""}|${env.DEV_CODES_FILE || ""}`;
  if (!store || key !== storeKey) {
    storeKey = key;
    store = env.CODES_TABLE ? new DynamoStore(env.CODES_TABLE)
      : env.DEV_CODES_FILE ? new FileStore(env.DEV_CODES_FILE)
      : new EnvStore(env);
    cache = null;
    seeded = false;
  }
  return store;
}

// ---------------- Cached list ----------------
let cache = null; // { at, codes }
let seeded = false;

async function seedOnce(env, s) {
  if (seeded || s.readonly) return;
  if (!(await s.isSeeded())) {
    const existing = new Set((await s.all()).map((c) => c.code));
    for (const code of envCodes(env)) {
      if (!existing.has(code)) {
        await s.put({ id: randomUUID(), code, label: "Imported", createdAt: nowIso(), lastUsedAt: null });
      }
    }
    await s.markSeeded();
  }
  seeded = true;
}

/** All access codes. Cached for up to a minute unless fresh is set. */
export async function listCodes(env, { fresh = false } = {}) {
  const s = getStore(env);
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.codes;
  try {
    await seedOnce(env, s);
    const codes = (await s.all()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    cache = { at: Date.now(), codes };
    return codes;
  } catch (err) {
    console.error("Could not load access codes:", err);
    if (fresh) throw new CodeError("Couldn't reach the access-code database. Check the Lambda's DynamoDB permission and CODES_TABLE setting.", 500);
    // Keep people signed in if the database hiccups: use the last list we had, else ACCESS_CODES.
    if (cache) return cache.codes;
    return new EnvStore(env).all();
  }
}

export function storageInfo(env) {
  const s = getStore(env);
  return { kind: s.kind, readonly: s.readonly };
}

// ---------------- Admin operations ----------------
function cleanLabel(label) {
  const v = typeof label === "string" ? label.trim() : "";
  if (v.length > 40) throw new CodeError("Keep the name under 40 characters.");
  return v;
}

function cleanCode(env, code) {
  const v = typeof code === "string" ? code.trim() : "";
  if (v.length < 6) throw new CodeError("Codes need at least 6 characters.");
  if (v.length > 64) throw new CodeError("Codes can be at most 64 characters.");
  if (/[\u0000-\u001f]/.test(v)) throw new CodeError("Codes can't contain control characters.");
  if (env.ADMIN_CODE && v === env.ADMIN_CODE.trim()) throw new CodeError("That's the admin code. Pick something else.");
  return v;
}

function writable(env) {
  const s = getStore(env);
  if (s.readonly) throw new CodeError("Code editing isn't set up yet (CODES_TABLE is missing), so codes can only be changed in ACCESS_CODES.", 409);
  return s;
}

export async function addCode(env, { label, code }) {
  const s = writable(env);
  const codes = await listCodes(env, { fresh: true });
  if (codes.length >= MAX_CODES) throw new CodeError(`You can have up to ${MAX_CODES} codes.`);
  const value = code && String(code).trim() ? cleanCode(env, code) : generateCode(codes);
  if (codes.some((c) => c.code === value)) throw new CodeError("That code is already in use.");
  const item = { id: randomUUID(), code: value, label: cleanLabel(label), createdAt: nowIso(), lastUsedAt: null };
  await s.put(item);
  cache = null;
  return item;
}

export async function updateCode(env, id, { label, code }) {
  const s = writable(env);
  const codes = await listCodes(env, { fresh: true });
  const item = codes.find((c) => c.id === id);
  if (!item) throw new CodeError("That code no longer exists.", 404);
  const next = { ...item };
  if (label !== undefined) next.label = cleanLabel(label);
  if (code !== undefined) {
    next.code = cleanCode(env, code);
    if (codes.some((c) => c.id !== id && c.code === next.code)) throw new CodeError("That code is already in use.");
  }
  await s.put(next);
  cache = null;
  return next;
}

export async function deleteCode(env, id) {
  const s = writable(env);
  const codes = await listCodes(env, { fresh: true });
  if (!codes.some((c) => c.id === id)) throw new CodeError("That code no longer exists.", 404);
  await s.remove(id);
  cache = null;
}

/** Records a sign-in time. Never throws: a failed write shouldn't block signing in. */
export async function recordSignIn(env, id) {
  try {
    const s = getStore(env);
    if (s.readonly) return;
    const item = (await listCodes(env)).find((c) => c.id === id);
    if (item) {
      item.lastUsedAt = nowIso();
      await s.put({ ...item });
    }
  } catch (err) {
    console.error("Could not record sign-in:", err);
  }
}

// ---------------- Code generator ----------------
// 3 words from 128 + 2 digits ≈ 200 million combinations, e.g. "maple-orbit-cactus-42".
const WORDS = (
  "acorn amber anchor apple arrow aspen atlas badge bamboo banjo basil beacon berry birch bison blaze bloom brook " +
  "cabin cactus canoe canyon cedar cello chalk cherry cider cinder clover cobalt comet coral cotton crane crystal " +
  "dawn delta desert dolphin dune eagle ember falcon fern fiddle finch fjord flint forest fossil fox galaxy garnet " +
  "geyser ginger glacier granite grove harbor hazel heron honey island ivory jade jasper juniper kayak kiwi lagoon " +
  "lantern laurel lemon lilac lotus lunar magnet mango maple marble meadow mesa meteor mint mocha moss nectar nova " +
  "oak oasis olive onyx orbit orchid otter panda pebble pepper pine planet plum polar prairie quartz quill raven reef " +
  "ridge river robin saffron sage sapphire sequoia shadow sierra sparrow spruce summit tango thistle tiger timber " +
  "tulip tundra velvet violet walnut willow"
).split(" ");

export function generateCode(existing = []) {
  const used = new Set(existing.map((c) => c.code));
  for (;;) {
    const words = [0, 1, 2].map(() => WORDS[randomInt(WORDS.length)]);
    const code = `${words.join("-")}-${randomInt(10, 100)}`;
    if (!used.has(code)) return code;
  }
}
