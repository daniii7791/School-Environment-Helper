// Local dev server: `npm run dev`, then open http://localhost:8788
// Reads settings from .dev.vars in the project folder.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handle, loadStaticFiles } from "./app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT) || 8788;

function loadDevVars() {
  const env = {};
  let text;
  try {
    text = readFileSync(join(root, ".dev.vars"), "utf8");
  } catch {
    console.error("Missing .dev.vars. Copy .dev.vars.example to .dev.vars and fill it in.");
    process.exit(1);
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return env;
}

const env = loadDevVars();
// Locally, access codes are kept in a small JSON file instead of DynamoDB.
if (!env.CODES_TABLE) env.DEV_CODES_FILE = join(root, ".dev-codes.json");
if (!env.CODES_TABLE) env.DEV_USAGE_FILE = join(root, ".dev-usage.json");
const staticFiles = loadStaticFiles(join(root, "public"));

createServer(async (req, res) => {
  try {
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`http://localhost:${PORT}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      duplex: "half",
    });
    const response = await handle(request, env, staticFiles);
    const headers = {};
    response.headers.forEach((v, k) => {
      if (k !== "set-cookie") headers[k] = v;
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers["set-cookie"] = cookies;
    res.writeHead(response.status, headers);
    if (response.body) {
      for await (const chunk of response.body) res.write(chunk);
    }
    res.end();
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end("Internal error");
  }
}).listen(PORT, () => console.log(`Homeroom running at http://localhost:${PORT}`));
