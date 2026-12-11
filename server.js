import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { startWebhookRuntime } from "./lib/webhook-delivery.js";
import { createDeveloperHandler } from "./lib/developer-api.js";
import { startMonitorRuntime } from "./lib/monitor-runtime.js";
import { createLedgerPool, checkLedgerRuntime } from "./lib/database-runtime.js";
import { publicOrigin } from "./lib/enterprise-identity.js";
import { createIdentityHandler } from "./lib/identity-http.js";
import { createPreprodReader, preprodProviderConfig, loadSettlementValidator } from "./lib/preprod.js";
import { assembleWalletTransaction, buildWalletTransaction, inspectInvoice } from "./lib/wallet-flow.js";
import { parseReceiptRequest, ReceiptError, verifyReceipt } from "./lib/receipt.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/favicon.ico", ["favicon.ico", "image/x-icon"]],
  ["/account", ["account.html", "text/html"]],
  ["/batches", ["batches.html", "text/html"]],
  ["/batches.css", ["batches.css", "text/css"]],
  ["/batches.js", ["batches.js", "text/javascript"]],
  ["/batch-csv.js", ["batch-csv.js", "text/javascript"]],
  ["/account.js", ["account.js", "text/javascript"]],
  ["/verify", ["verify.html", "text/html"]],
  ["/verify.js", ["verify.js", "text/javascript"]],
  ["/art/settlement-panorama.webp", ["art/settlement-panorama.webp", "image/webp"]],
  ["/art/verification-glass.webp", ["art/verification-glass.webp", "image/webp"]],
  ["/art/settlement-atlas.svg", ["art/settlement-atlas.svg", "image/svg+xml"]],
  ["/art/settlement-network.svg", ["art/settlement-network.svg", "image/svg+xml"]],
  ["/workspace", ["workspace.html", "text/html"]],
  ["/landing.css", ["landing.css", "text/css"]],
  ["/landing.js", ["landing.js", "text/javascript"]],
  ["/pay", ["pay.html", "text/html"]],
  ["/checkout.js", ["checkout.js", "text/javascript"]],
  ["/wallet.js", ["wallet.js", "text/javascript"]],
  ["/theme.css", ["theme.css", "text/css"]],
  ["/theme.js", ["theme.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/ledger.js", ["ledger.js", "text/javascript"]],
  ["/invoice.js", ["invoice.js", "text/javascript"]],
]);

for (const name of ["git-fork", "wallet", "building-bank", "sparkles", "receipt", "circle-check", "arrows-split", "cloud-off", "alert-triangle", "moon", "sun"]) {
  assets.set(`/icons/${name}.svg`, [
    `../node_modules/@tabler/icons/icons/outline/${name}.svg`,
    "image/svg+xml",
  ]);
}

// A release-specific path prevents browser/CDN caches from mixing new HTML
// with an older stylesheet or script. The same digest covers dependent artwork.
const landingAssets = new Map();
const releaseHash = createHash("sha256");
for (const [path, [file, type]] of assets) {
  if (type === "text/css" || type === "text/javascript" || type.startsWith("image/")) {
    const bytes = await readFile(new URL("./web/" + file, import.meta.url));
    landingAssets.set(path, { bytes, type });
    releaseHash.update(path).update("\0").update(bytes).update("\0");
  }
}
const releasePrefix = "/assets/" + releaseHash.digest("hex").slice(0, 24);
// The deployed image is immutable. Prepare HTML once, keeping client caching
// disabled; legacy asset paths reuse the already-loaded release bytes.
const htmlPages = new Map();
for (const [path, [file, type]] of assets) {
  if (type !== "text/html") continue;
  const html=await readFile(new URL("./web/"+file,import.meta.url),"utf8");
  htmlPages.set(path,Buffer.from(html.replace(/(href|src)="(\/[^"?#]+)"/g,
    (original,attribute,file)=>landingAssets.has(file)?attribute+'="'+releasePrefix+file+'"':original)));
}
async function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new ReceiptError(415, "Use application/json.");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) {
      request.resume();
      throw new ReceiptError(413, "The wallet payload is too large.");
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    // Report malformed JSON with the same status as an invalid root value.
  }
  throw new ReceiptError(400, "Enter a valid JSON object.");
}

async function sendJson(response, operation) {
  response.setHeader("Content-Type", "application/json");
  response.setHeader("Cache-Control", "no-store");
  try {
    const body = await operation();
    response.writeHead(200).end(JSON.stringify(body));
  } catch (error) {
    const known = error instanceof ReceiptError;
    response.writeHead(known ? error.status : 502).end(JSON.stringify({
      error: known ? error.message : "The Cardano operation could not be completed. Check wallet funds and provider configuration.",
    }));
  }
}

const ledgerPool = createLedgerPool();
let ledgerProbe;
let lastLedgerProbe = { status: "not_checked", at: 0 };
async function ledgerStatus() {
  if (!ledgerPool) return "not_configured";
  if (Date.now() - lastLedgerProbe.at < 10000) return lastLedgerProbe.status;
  if (!ledgerProbe) ledgerProbe = checkLedgerRuntime(ledgerPool).catch(() => "unavailable").then(status => {
    lastLedgerProbe = {status, at: Date.now()}; return status;
  }).finally(() => { ledgerProbe = undefined; });
  return ledgerProbe;
}

const monitorRuntime = startMonitorRuntime(ledgerPool,{ledgerStatus,log:event=>console.log(JSON.stringify(event))});
const webhookRuntime=startWebhookRuntime(ledgerPool,{ledgerStatus,log:event=>console.log(JSON.stringify(event))});
const developerEnabled=process.env.SPLITLEDGER_DEVELOPER_API_ENABLED==="1";
const handleDeveloper=createDeveloperHandler({pool:ledgerPool,ledgerStatus,readJson,enabled:developerEnabled});
const accountOrigin = publicOrigin(process.env.SPLITLEDGER_PUBLIC_ORIGIN);
const handleIdentity = createIdentityHandler({pool:ledgerPool,origin:accountOrigin,ledgerStatus,readJson,
  getPreprodReader:()=>createPreprodReader(process.env.BLOCKFROST_PROJECT_ID),
});
const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", "no-store, max-age=0");
  response.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  const path = request.url.split("?")[0];
  const projectId = process.env.BLOCKFROST_PROJECT_ID;
  if (await handleDeveloper(request,response,path)) return;
  if (await handleIdentity(request,response,path)) return;
  if (["/api/issue", "/api/pay", "/api/witness"].includes(path)) {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    await sendJson(response, async () => {
      const data = await readJson(request);
      if (path === "/api/witness") return assembleWalletTransaction(data);
      return buildWalletTransaction(path === "/api/issue" ? "issue" : "pay", data, projectId);
    });
    return;
  }
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  if (path === "/healthz" || path === "/health/live") {
    response.writeHead(200, { "Content-Type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  if (path === "/health/ready") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    try {
      await loadSettlementValidator();
      if (ledgerPool && await ledgerStatus() !== "ready") { response.writeHead(503).end('{"status":"unavailable"}'); return; }
      response.writeHead(200).end('{"status":"ok"}');
    } catch {
      response.writeHead(503).end('{"status":"unavailable"}');
    }
    return;
  }
  if (path === "/api/platform") {
    await sendJson(response, async () => {
      let validator=null;
      try { validator=await loadSettlementValidator(); } catch { /* explicit unavailable status */ }
      const database=await ledgerStatus();
      return { network: "preprod", validator: validator ? "ready" : "unavailable", validatorHash:validator?.hash??null,validatorAddress:validator?.address??null,assetRelease:releasePrefix.split("/").at(-1),
        provider: preprodProviderConfig(projectId) ? "configured" : "not_configured",
        ledgerDatabase: database, organizationAccess: accountOrigin && ledgerPool && database === "ready" ? "enabled" : "not_enabled", workspace: "browser_local", backgroundMonitoring: monitorRuntime.status(), developerApi: developerEnabled && ledgerPool && database==="ready" ? "enabled":"not_enabled", webhookDelivery: webhookRuntime.status(), evidenceSchema: "splitledger.settlement.v1" };
    });
    return;
  }
  if (path === "/api/invoice" || path === "/api/receipt") {
    await sendJson(response, async () => {
      const params = new URL(request.url, "http://localhost").searchParams;
      if (path === "/api/invoice") return inspectInvoice(params.get("invoiceOutput"), projectId);
      const input = parseReceiptRequest(params);
      const chain = createPreprodReader(projectId);
      const validator = await loadSettlementValidator();
      return verifyReceipt(input, chain, validator);
    });
    return;
  }
  if (path.startsWith(releasePrefix + "/")) {
    const versioned = landingAssets.get(path.slice(releasePrefix.length));
    if (!versioned) { response.writeHead(404).end(); return; }
    response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    response.writeHead(200, { "Content-Type": versioned.type + "; charset=utf-8" }).end(versioned.bytes);
    return;
  }
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }
  const content=htmlPages.get(path)??landingAssets.get(path)?.bytes;
  if(!content){response.writeHead(500).end();return;}
  response.writeHead(200, { "Content-Type": `${asset[1]}; charset=utf-8` }).end(content);
}).listen(Number(process.env.PORT ?? 3000), "0.0.0.0");

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    const stopped=Promise.all([monitorRuntime.stop(),webhookRuntime.stop()]);
    server.close(() => { stopped.then(()=>ledgerPool?.end()).catch(()=>{process.exitCode=1;}); });
  });
}
