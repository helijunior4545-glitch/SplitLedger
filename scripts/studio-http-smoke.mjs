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
const platform = await (await request("/api/platform",200)).json();
assert.equal(platform.ledgerDatabase,"not_configured");
assert.match(platform.assetRelease,/^[a-f0-9]{24}$/);
assert.match(platform.validatorHash,/^[a-f0-9]{56}$/);
assert.match(platform.validatorAddress,/^addr_test1/);
assert.equal(platform.workspace,"browser_local");
assert.equal(platform.organizationAccess,"not_enabled");
assert.equal(platform.backgroundMonitoring,"not_enabled");
assert.equal(platform.developerApi,"not_enabled");
assert.equal(platform.webhookDelivery,"not_enabled");
await request("/api/v1/operations",503);
await request("/api/v1/audit",503);
await request("/api/session",503);
await request("/api/wallets",503);
await request("/api/organization/payments",503);
await request("/api/organization/operations",503);
await request("/api/organization/audit",503);
await request("/api/organization/draft",405);
await request("/api/organization/prepare-issue",405);
await request("/api/organization/requeue-webhook",405);
await request("/api/wallets/challenge",405);
await request("/api/session/login",405);
const account=await (await request("/account",200)).text();
assert.match(account,/Organization sign-in/);
assert.match(account,/Verified payment wallets/);
assert.match(account,/Organization payments/);
assert.match(account,/id="operations-metrics"/);
assert.match(account,/id="control-plane"/);
assert.match(account,/id="review-queue"/);
assert.match(account,/Needs attention/);
assert.match(account,/id="issue-progress"/);
const accountScript=account.match(/src="(\/assets\/[a-f0-9]{24}\/account\.js)"/)[1];
await request(accountScript.replace(/account\.js$/,"wallet.js"),200);
assert.match(account,/src="\/assets\/[a-f0-9]{24}\/account\.js"/);
const landing = await (await request("/", 200)).text();
assert.match(landing, /One invoice/);
assert.match(landing, /Settlement lifecycle/);
assert.match(landing, /Integration architecture/);
assert.match(landing, /Signed webhook/);
assert.match(landing, /id="verification"/);
assert.match(landing, /id="chain-evidence"/);
assert.ok(landing.includes("https://preprod.cardanoscan.io/transaction/1f467ffa2fd0e8c510d387fd568c13bd0da3fa156c06cd0883955c9dab8367f4"));
assert.ok(landing.includes("fc41c89e72bc668b78deaf36c81a2a1d80838112d6124f56a25faeef"));
assert.match(landing, /not a SplitLedger settlement/);
assert.match(landing, /Funded invoice issuance, payment and receipt verification are pending/);
assert.doesNotMatch(landing, /Three ways to work|Every payout has a trace/);
const stylesheet = landing.match(/href="(\/assets\/[a-f0-9]{24}\/landing\.css)"/)?.[1];
const script = landing.match(/src="(\/assets\/[a-f0-9]{24}\/landing\.js)"/)?.[1];
assert.ok(stylesheet && script,"Versioned CSS and JS must be referenced in HTML");
const css = await request(stylesheet,200);
assert.match(css.headers.get("content-type"), /text\/css/);
assert.match(css.headers.get("cache-control"), /immutable/);
assert.match(await css.text(), /Layout stabilization/);
const js = await request(script,200);
assert.match(js.headers.get("content-type"), /text\/javascript/);
assert.match(await js.text(), /readPlatform/);
const prefix = stylesheet.slice(0,-"/landing.css".length);
assert.equal(prefix,"/assets/"+platform.assetRelease);
for (const file of ["/art/settlement-atlas.svg","/art/settlement-network.svg","/icons/git-fork.svg"]) {
  const response = await request(prefix+file,200);
  assert.match(response.headers.get("content-type"), /image\/svg\+xml/);
}
for (const file of ["verification-glass.webp","settlement-panorama.webp"]) {
  const artwork = await request(prefix+"/art/"+file,200);
  assert.match(artwork.headers.get("content-type"), /image\/webp/);
  assert.match(artwork.headers.get("cache-control"), /immutable/);
  assert.equal(Buffer.from(await artwork.arrayBuffer()).subarray(8,12).toString(),"WEBP");
}
assert.match((await request("/",200)).headers.get("cache-control"),/no-store/);
const legacyCss=await request("/landing.css",200);
assert.match(legacyCss.headers.get("cache-control"),/no-store/);
assert.equal(await legacyCss.text(),await (await request(stylesheet,200)).text());
assert.equal(await (await request("/",200)).text(),landing);
await request("/assets/obsolete/landing.js",404);
const workspace=await (await request("/workspace", 200)).text();
assert.match(workspace, /Payment activity/);
assert.ok(workspace.includes(prefix+"/style.css"));
assert.ok(workspace.includes(prefix+"/app.js"));
for(const file of ["/style.css","/app.js","/checkout.js","/invoice.js","/ledger.js","/wallet.js"])assert.match((await request(prefix+file,200)).headers.get("cache-control"),/immutable/);
assert.match(await (await request("/verify", 200)).text(), /Settlement lookup/);
const batches=await (await request("/batches",200)).text();
for(const file of ["landing.css","theme.css","theme.js","batches.css","batches.js"])assert.ok(batches.includes(prefix+"/"+file));
for(const file of ["batch-csv.js","theme.js","theme.css","batches.js","batches.css"])assert.match((await request(prefix+"/"+file,200)).headers.get("cache-control"),/immutable/);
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
