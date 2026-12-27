#!/usr/bin/env node
// Item 26: compile backend to plain JS for production (no tsx at runtime).
// tsc emits dist/ mirroring src/, then import specifiers are rewritten to
// Node-ESM form: "@/lib/x" (tsconfig paths alias) and extensionless
// relative imports become relative paths with an explicit .js extension.
// Fails loudly if a rewritten target does not exist in dist/, so a broken
// alias can never ship as a boot-time ERR_MODULE_NOT_FOUND.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

rmSync(dist, { recursive: true, force: true });
execFileSync(
  process.execPath,
  [path.join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"],
  { cwd: root, stdio: "inherit" },
);

function* jsFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(full);
    else if (entry.name.endsWith(".js")) yield full;
  }
}

let rewritten = 0;
for (const file of jsFiles(dist)) {
  const source = readFileSync(file, "utf8");
  const out = source.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(@\/[^"']+|\.\.?\/[^"']+)\2/g,
    (match, prefix, quote, spec) => {
      if (/\.(js|mjs|json)$/.test(spec)) return match;
      const target = spec.startsWith("@/")
        ? path.join(dist, spec.slice(2))
        : path.resolve(path.dirname(file), spec);
      const candidates = [`${target}.js`, path.join(target, "index.js")];
      const found = candidates.find((c) => existsSync(c));
      if (!found) throw new Error(`build: cannot resolve "${spec}" imported by ${file}`);
      let rel = path.relative(path.dirname(file), found).split(path.sep).join("/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      rewritten += 1;
      return `${prefix}${quote}${rel}${quote}`;
    },
  );
  if (out !== source) writeFileSync(file, out);
}
console.log(`build: dist/ compiled, ${rewritten} import specifier(s) rewritten`);
