import assert from "node:assert/strict";

const base = process.env.STUDIO_SMOKE_URL ?? "http://127.0.0.1:3105";

async function request(path, status, options = {}) {
  const response = await fetch(new URL(path, base), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    ...options,
  });
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  return response;
}

for (const path of ["/healthz", "/health/live", "/health/ready"]) {
  assert.deepEqual(await (await request(path, 200)).json(), { status: "ok" });
}
const landing = await (await request("/", 200)).text();
assert.match(landing, /One invoice/);
assert.match(landing, /Settlement lifecycle/);
assert.match(await (await request("/workspace", 200)).text(), /Payment activity/);
assert.match(await (await request("/verify", 200)).text(), /Settlement lookup/);
assert.match(await (await request("/art/settlement-network.svg", 200)).text(), /<svg/);
await request("/verify.js", 200);
await request("/api/receipt?invoiceOutput=bad", 400);
assert.match(await (await request("/pay", 200)).text(), /Pay an invoice/);
const icon = await request("/icons/wallet.svg", 200);
assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
assert.match(await icon.text(), /<svg/);
await request("/.env", 404);
await request("/blueprint/plutus.json", 404);
await request("/api/pay", 405);

const reference = "a".repeat(64) + "#0";
const query = new URLSearchParams({ invoiceOutput: reference });
const invoice = await request(`/api/invoice?${query}`, 503);
assert.match((await invoice.json()).error, /Preprod verification is not configured/);
await request("/api/issue", 415, { method: "POST" });

console.log("Studio HTTP smoke passed.");
