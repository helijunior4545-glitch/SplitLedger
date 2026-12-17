import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./src/app.ts";
import { loadConfig } from "./src/config/env.ts";
import { createWorkflow } from "./workflow.mjs";

const make = (opts = {}) => createApp(createWorkflow(), opts);
const post = (app, path, body, headers = {}) =>
  app.request(path, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
test("configuration defaults have runtime types and guarded execution requires persistence", () => {
  const c = loadConfig({});
  assert.equal(c.PORT, 8000);
  assert.equal(c.SPLITLEDGER_RATE_LIMIT, 240);
  assert.equal(c.SPLITLEDGER_METRICS_ENABLED, false);
  assert.throws(() => loadConfig({ PORT: "0" }), /PORT/);
  assert.throws(
    () => loadConfig({ SPLITLEDGER_TESTNET_GUARD: "secret" }),
    /SPLITLEDGER_WORKFLOW_DATABASE_URL/,
  );
  assert.throws(
    () => loadConfig({ SPLITLEDGER_WORKFLOW_DATABASE_URL: "secret" }),
    (e) => !e.message.includes("secret"),
  );
});
test("OpenAPI documents registered routes, schemas and authentication", async () => {
  const app = make();
  const res = await app.request("/openapi.json");
  assert.equal(res.status, 200);
  const spec = await res.json();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(
    spec.paths["/api/workflow/requests/{id}/testnet/submit"].post.requestBody,
  );
  assert.deepEqual(spec.paths["/api/workflow"].get.security, [
    { workspaceBearer: [] },
  ]);
  assert.deepEqual(spec.paths["/api/evaluate"].post.security, []);
  assert.equal(
    spec.paths["/api/evaluate"].post.requestBody.content["application/json"]
      .schema.additionalProperties,
    false,
  );
});
test("structured errors, security headers and strict request schema", async () => {
  const app = make();
  const unauthorized = await app.request("/api/workflow");
  assert.equal(unauthorized.status, 401);
  const msg = await unauthorized.json();
  assert.equal(msg.code, "AUTH_REQUIRED");
  for (const res of [
    unauthorized,
    await app.request("/unknown"),
    await post(app, "/api/evaluate", { extra: true }),
  ]) {
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  }
  assert.equal(
    (
      await post(app, "/api/workflow/workspaces", {
        mode: "simulation",
        extra: true,
      })
    ).status,
    400,
  );
  assert.equal(
    (await app.request("/api/evaluate", { method: "POST", body: "{}" })).status,
    415,
  );
  assert.equal(
    (
      await app.request("/api/evaluate", {
        method: "POST",
        body: "{",
        headers: { "content-type": "application/json" },
      })
    ).status,
    400,
  );
});
test("body limit enforced without content-length header", async () => {
  const app = make();
  const req = new Request("http://localhost/api/evaluate", {
    method: "POST",
    body: new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(9000));
        c.enqueue(new Uint8Array(9000));
        c.close();
      },
    }),
    duplex: "half",
    headers: { "content-type": "application/json" },
  });
  assert.equal(req.headers.get("content-length"), null);
  assert.equal((await app.fetch(req)).status, 413);
});
test("rate limiting ignores spoofed forwarding headers and includes retry window", async () => {
  const app = make({ rateLimit: 20 });
  for (let i = 0; i < 5; i++)
    assert.equal(
      (
        await post(
          app,
          "/api/workflow/workspaces",
          { mode: "simulation" },
          { "x-forwarded-for": "192.0.2." + i },
        )
      ).status,
      201,
    );
  const res = await post(
    app,
    "/api/workflow/workspaces",
    { mode: "simulation" },
    { "x-forwarded-for": "192.0.2.99" },
  );
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) >= 1);
  assert.equal((await res.json()).code, "RATE_LIMIT");
  assert.equal((await app.request("/health/live")).status, 200);
});
test("metrics opt-in and unexpected exceptions redact private error details", async () => {
  assert.equal((await make().request("/api/metrics")).status, 404);
  const workflow = createWorkflow();
  const app = createApp(
    {
      ...workflow,
      view() {
        throw Error("private-db-password");
      },
    },
    { metrics: true },
  );
  const res = await app.request("/api/workflow", {
    headers: { authorization: "Bearer slw_" + "a".repeat(64) },
  });
  assert.equal(res.status, 500);
  const body = await res.text();
  assert.ok(!body.includes("private-db-password"));
  assert.ok(body.includes("INTERNAL_ERROR"));
  const metrics = await (await app.request("/api/metrics")).json();
  assert.equal(metrics.scope, "process");
  assert.equal(metrics.operations.workspace_view.errors, 1);
});
