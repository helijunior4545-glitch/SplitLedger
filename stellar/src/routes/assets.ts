import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { Hono } from "hono";
import { DEFAULT_CSP } from "../middleware/http.ts";
import type { AppEnv } from "../types.ts";
const files = {
  "/": ["index.html", "text/html"],
  "/style.css": ["style.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
  "/workflow.js": ["workflow.js", "text/javascript"],
  "/wallet-adapter.mjs": ["wallet-adapter.mjs", "text/javascript"],
  "/vendor/varial-7.0.0.js": ["vendor/varial-7.0.0.js", "text/javascript"],
} as const;
const assets = await Promise.all(
  Object.entries(files).map(async ([path, [name, type]]) => ({
    path,
    type,
    body: new Uint8Array(
      await readFile(new URL("../../web/" + name, import.meta.url)),
    ),
  })),
);
// Only the prebuilt, enumerated assets are exposed; URL paths never reach filesystem resolution.
const enterpriseRoot = new URL("../../web-enterprise/", import.meta.url);
async function loadEnterprise() {
  let html: string;
  try {
    html = await readFile(new URL("index.html", enterpriseRoot), "utf8");
  } catch (e) {
    if (e && typeof e === "object" && "code" in e && e.code === "ENOENT")
      return null;
    throw e;
  }
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (match) =>
      "'sha256-" + createHash("sha256").update(match[1]).digest("base64") + "'",
  );
  if (!hashes.length) throw Error("Missing SvelteKit hydration hash.");
  const staticAssets: {
    path: string;
    type: string;
    body: Uint8Array<ArrayBuffer>;
  }[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(new URL(dir, enterpriseRoot), {
      withFileTypes: true,
    })) {
      if (!/^[A-Za-z0-9_.-]+$/.test(entry.name) || entry.name.startsWith("."))
        continue;
      const path = dir + entry.name;
      if (entry.isDirectory()) await walk(path + "/");
      else if (entry.isFile()) {
        const type = path.endsWith(".js")
          ? "text/javascript"
          : path.endsWith(".css")
            ? "text/css"
            : path.endsWith(".json")
              ? "application/json"
              : null;
        if (type)
          staticAssets.push({
            path: "/enterprise/" + path,
            type,
            body: new Uint8Array(await readFile(new URL(path, enterpriseRoot))),
          });
      }
    }
  }
  await walk("_app/");
  const csp =
    DEFAULT_CSP.replace(
      "script-src 'self'",
      "script-src 'self' " + hashes.join(" "),
    ) +
    "; style-src-attr 'unsafe-hashes' 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='";
  return { html, csp, staticAssets };
}
const enterprise = await loadEnterprise();
export function assetRoutes(app: Hono<AppEnv>) {
  app.get("/enterprise", (c) => c.redirect("/enterprise/", 308));
  app.get("/enterprise/", (c) => {
    c.set("operation", "enterprise_asset");
    if (!enterprise)
      return new Response(
        "Organization frontend not built. Run npm run frontend:build.",
        {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        },
      );
    return new Response(enterprise.html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": enterprise.csp,
      },
    });
  });
  for (const asset of enterprise?.staticAssets ?? [])
    app.get(asset.path, (c) => {
      c.set("operation", "enterprise_asset");
      return new Response(asset.body, {
        headers: { "Content-Type": asset.type + "; charset=utf-8" },
      });
    });

  for (const asset of assets)
    app.get(asset.path, (c) => {
      c.set("operation", "static_asset");
      return new Response(asset.body, {
        headers: { "Content-Type": asset.type + "; charset=utf-8" },
      });
    });
}
