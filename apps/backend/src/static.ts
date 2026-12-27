// Single-service deployment (Joe, 27 Dec 2026): the backend serves the
// Mini App at / and the admin panel at /admin, so there is one Render web
// service instead of three. API/webhook/health paths always pass through;
// only GET/HEAD page/asset requests are served from the built dist folders
// (apps/miniapp/dist, apps/admin/dist — built in the Render build command).

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // apps/backend/src
const MINIAPP_DIST = path.resolve(here, "../../miniapp/dist");
const ADMIN_DIST = path.resolve(here, "../../admin/dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

const PASS_THROUGH = ["/api/", "/telegram/", "/healthz", "/readyz"];

async function serveFile(root: string, rel: string): Promise<Response | null> {
  const filePath = path.resolve(root, "." + rel);
  if (!filePath.startsWith(root + path.sep) && filePath !== root) return null;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }
  const body = await readFile(filePath);
  const ext = path.extname(filePath);
  const immutable = rel.includes("/assets/");
  return new Response(body, {
    headers: {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": immutable
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    },
  });
}

/** Returns a Response for page/asset GETs, or null to pass to the API app. */
export async function serveStatic(req: Request): Promise<Response | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const { pathname } = new URL(req.url);
  if (PASS_THROUGH.some((p) => pathname === p || pathname.startsWith(p))) return null;

  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  const root = isAdmin ? ADMIN_DIST : MINIAPP_DIST;
  const rel = isAdmin ? pathname.slice("/admin".length) || "/" : pathname;

  const file = await serveFile(root, rel === "/" ? "/index.html" : rel);
  if (file) return file;
  // SPA fallback for client routes; asset-looking paths 404 honestly.
  if (path.extname(rel)) return new Response("not found", { status: 404 });
  return serveFile(root, "/index.html");
}
