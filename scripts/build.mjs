// Builds homeroom-lambda.zip, ready to upload to AWS Lambda.
// Contents: index.mjs (the app + Anthropic SDK bundled into one file) and public/.
import { build } from "esbuild";
import { cpSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const zip = join(root, "homeroom-lambda.zip");

rmSync(dist, { recursive: true, force: true });
if (existsSync(zip)) rmSync(zip);
mkdirSync(dist);

await build({
  entryPoints: [join(root, "src", "lambda.mjs")],
  outfile: join(dist, "index.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  minify: true,
  legalComments: "none",
  // Some bundled packages use require(); give ESM output a require() to call.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
cpSync(join(root, "public"), join(dist, "public"), { recursive: true });

// tar ships with Windows 10+, macOS and Linux; "-a" picks the zip format from the extension.
const tar = process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
execFileSync(tar, ["-a", "-c", "-f", zip, "index.mjs", "public"], { cwd: dist, stdio: "inherit" });
console.log("Built", zip);
