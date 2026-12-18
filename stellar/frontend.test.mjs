import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createApp } from "./src/app.ts";
import { createWorkflow } from "./workflow.mjs";
import { money, workspacePath, api } from "./frontend/src/lib/api.ts";

const built = existsSync(
  new URL("./web-enterprise/index.html", import.meta.url),
);
test("financial frontend formats exact decimals without number conversion", () => {
  assert.equal(money("123456789012.1234567"), "123,456,789,012.1234567");
  assert.equal(money("0.0000000"), "0");
  assert.equal(money("-10000.1000000"), "-10,000.1");
  assert.equal(
    workspacePath("a/b", "x y"),
    "/api/iam/organizations/a%2Fb/workspaces/x%20y",
  );
});
test("API client rejects external URLs before fetch", async () => {
  await assert.rejects(api("https://example.com/api/x"), /Invalid API path/);
  await assert.rejects(api("/api/../x"), /Invalid API path/);
});
test(
  "compiled dashboard has exact hydration CSP, served assets and isolated legacy policy",
  { skip: !built },
  async () => {
    const app = createApp(createWorkflow());
    const redirect = await app.request("/enterprise");
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get("location"), "/enterprise/");
    const page = await app.request("/enterprise/");
    assert.equal(page.status, 200);
    const html = await page.text(),
      csp = page.headers.get("content-security-policy");
    assert.match(html, /Policy sandbox/);
    assert.match(html, /Organization access/);
    assert(!csp.includes("unsafe-inline"));
    assert(!csp.includes("unsafe-eval"));
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert(scripts.length);
    for (const [, script] of scripts) {
      const hash = createHash("sha256").update(script).digest("base64");
      assert(csp.includes("'sha256-" + hash + "'"));
      assert(html.includes(hash));
    }
    for (const [, asset] of html.matchAll(/href="\.\/(_app\/[^"]+)"/g)) {
      const res = await app.request("/enterprise/" + asset);
      assert.equal(res.status, 200, asset);
      assert.ok((await res.arrayBuffer()).byteLength > 0);
    }
    assert.equal(
      (await app.request("/enterprise/_app/missing.js")).status,
      404,
    );
    const legacy = await app.request("/");
    assert.equal(legacy.status, 200);
    assert(!legacy.headers.get("content-security-policy").includes("sha256-"));
  },
);
