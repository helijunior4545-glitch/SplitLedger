import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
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
export function assetRoutes(app: Hono<AppEnv>) {
  for (const asset of assets)
    app.get(asset.path, (c) => {
      c.set("operation", "static_asset");
      return new Response(asset.body, {
        headers: { "Content-Type": asset.type + "; charset=utf-8" },
      });
    });
}
