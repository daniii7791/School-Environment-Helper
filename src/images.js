// Image uploads for the study assistant: validation and a per-person daily allowance.
//
// Cost control:
// - The browser shrinks every image (longest edge IMAGE_MAX_DIM px) and re-encodes it as JPEG.
// - The server re-checks the real pixel size, so skipping the browser step doesn't help.
// - Each access code gets IMAGES_PER_DAY uploads per day (resets at midnight UTC).
//
// Where the counts live:
// - On AWS: the same DynamoDB table as the access codes (CODES_TABLE), one row per
//   person with id "usage#<fingerprint>". Only GetItem/PutItem are used, which the
//   Lambda's existing policy already allows.
// - Locally: a JSON file (DEV_USAGE_FILE, set by the dev server).
// - Neither: kept in memory (resets whenever the Lambda restarts).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export const USAGE_PREFIX = "usage#";

const int = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function imageLimits(env) {
  return {
    perDay: int(env.IMAGES_PER_DAY, 10),
    perMessage: int(env.IMAGES_PER_MESSAGE, 3),
    maxDim: int(env.IMAGE_MAX_DIM, 1024), // ~1,400 input tokens at 1024x1024
    // Keeps a full message (3 images, base64) well under Lambda's 6 MB request limit.
    maxBytes: int(env.IMAGE_MAX_BYTES, 700_000),
  };
}

// ---------------- Validation ----------------
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) { i += 1; continue; } // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; } // no length field
    const len = buf.readUInt16BE(i + 2);
    const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSOF) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

/** Returns { data } (base64 JPEG) or { error } with a message for the student. */
export function checkImage(env, img) {
  const { maxDim, maxBytes } = imageLimits(env);
  const data = typeof img?.data === "string" ? img.data.replace(/^data:image\/jpeg;base64,/, "") : "";
  if (!data || !/^[A-Za-z0-9+/]+=*$/.test(data)) return { error: "One of the images couldn't be read." };
  const buf = Buffer.from(data, "base64");
  if (buf.length > maxBytes) return { error: "One of the images is too large." };
  const size = jpegSize(buf);
  if (!size || !size.width || !size.height) return { error: "One of the images couldn't be read." };
  if (Math.max(size.width, size.height) > maxDim + 1) {
    return { error: "One of the images is too large. Refresh the page and try again." };
  }
  return { data };
}

// ---------------- Usage storage ----------------
const today = () => new Date().toISOString().slice(0, 10);

class MemoryUsage {
  rows = new Map();
  async get(id) {
    return this.rows.get(id) || null;
  }
  async put(item) {
    this.rows.set(item.id, item);
    return true;
  }
}

class FileUsage {
  constructor(path) {
    this.path = path;
  }
  read() {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : {};
  }
  async get(id) {
    return this.read()[id] || null;
  }
  async put(item) {
    const all = this.read();
    all[item.id] = item;
    writeFileSync(this.path, JSON.stringify(all, null, 2));
    return true;
  }
}

class DynamoUsage {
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
  async get(id) {
    const doc = await this.client();
    const res = await doc.send(new this.lib.GetCommand({ TableName: this.table, Key: { id }, ConsistentRead: true }));
    return res.Item || null;
  }
  /** Writes only if nobody else changed the row since `prev` was read. Returns false on a clash. */
  async put(item, prev) {
    const doc = await this.client();
    const cond = prev
      ? { ConditionExpression: "#v = :v", ExpressionAttributeNames: { "#v": "version" }, ExpressionAttributeValues: { ":v": prev.version ?? 0 } }
      : { ConditionExpression: "attribute_not_exists(id)" };
    try {
      await doc.send(new this.lib.PutCommand({ TableName: this.table, Item: item, ...cond }));
      return true;
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") return false;
      throw err;
    }
  }
}

let store = null;
let storeKey = "";
function getStore(env) {
  const key = `${env.CODES_TABLE || ""}|${env.DEV_USAGE_FILE || ""}`;
  if (!store || key !== storeKey) {
    storeKey = key;
    store = env.CODES_TABLE ? new DynamoUsage(env.CODES_TABLE)
      : env.DEV_USAGE_FILE ? new FileUsage(env.DEV_USAGE_FILE)
      : new MemoryUsage();
  }
  return store;
}

const rowId = (fp) => USAGE_PREFIX + fp;
const usedOf = (row) => (row && row.day === today() ? row.used : 0);

/** Adds `delta` (negative to refund) unless it would go over the limit. Safe across parallel Lambdas. */
async function change(env, fp, delta, limit) {
  const s = getStore(env);
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await s.get(rowId(fp));
    const used = usedOf(row);
    if (delta > 0 && used + delta > limit) return { ok: false, used };
    const next = { id: rowId(fp), day: today(), used: Math.max(0, used + delta), version: (row?.version ?? 0) + 1 };
    if (await s.put(next, row)) return { ok: true, used: next.used };
  }
  throw new Error("Couldn't update the image count. Try again.");
}

export async function imageQuota(env, fp) {
  const limits = imageLimits(env);
  const used = usedOf(await getStore(env).get(rowId(fp)));
  return { limit: limits.perDay, used, remaining: Math.max(0, limits.perDay - used), perMessage: limits.perMessage, maxDim: limits.maxDim, maxBytes: limits.maxBytes };
}

/** Claims n uploads before calling the API. Returns false if that would go over today's allowance. */
export async function reserveImages(env, fp, n) {
  return (await change(env, fp, n, imageLimits(env).perDay)).ok;
}

/** Gives uploads back when the API call fails. Never throws. */
export async function refundImages(env, fp, n) {
  try {
    await change(env, fp, -n, Infinity);
  } catch (err) {
    console.error("Could not refund image uploads:", err);
  }
}
