import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createPreprodReader, loadSettlementValidator } from "./lib/preprod.js";
import { assembleWalletTransaction, buildWalletTransaction, inspectInvoice } from "./lib/wallet-flow.js";
import { parseReceiptRequest, ReceiptError, verifyReceipt } from "./lib/receipt.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/verify", ["verify.html", "text/html"]],
  ["/verify.js", ["verify.js", "text/javascript"]],
  ["/art/settlement-atlas.svg", ["art/settlement-atlas.svg", "image/svg+xml"]],
  ["/art/settlement-network.svg", ["art/settlement-network.svg", "image/svg+xml"]],
  ["/workspace", ["workspace.html", "text/html"]],
  ["/landing.css", ["landing.css", "text/css"]],
  ["/landing.js", ["landing.js", "text/javascript"]],
  ["/pay", ["pay.html", "text/html"]],
  ["/checkout.js", ["checkout.js", "text/javascript"]],
  ["/wallet.js", ["wallet.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/ledger.js", ["ledger.js", "text/javascript"]],
  ["/invoice.js", ["invoice.js", "text/javascript"]],
]);

for (const name of ["git-fork", "wallet", "building-bank", "sparkles", "receipt", "circle-check"]) {
  assets.set(`/icons/${name}.svg`, [
    `../node_modules/@tabler/icons/icons/outline/${name}.svg`,
    "image/svg+xml",
  ]);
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

const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  const path = request.url.split("?")[0];
  const projectId = process.env.BLOCKFROST_PROJECT_ID;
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
      response.writeHead(200).end('{"status":"ok"}');
    } catch {
      response.writeHead(503).end('{"status":"unavailable"}');
    }
    return;
  }
  if (path === "/api/platform") {
    await sendJson(response, async () => {
      let validatorReady = false;
      try { await loadSettlementValidator(); validatorReady = true; } catch { /* explicit unavailable status */ }
      return { network: "preprod", validator: validatorReady ? "ready" : "unavailable",
        provider: projectId?.startsWith("preprod") ? "configured" : "not_configured",
        workspace: "browser_local", backgroundMonitoring: "not_enabled", evidenceSchema: "splitledger.settlement.v1" };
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
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(`./web/${asset[0]}`, import.meta.url));
    response.writeHead(200, { "Content-Type": `${asset[1]}; charset=utf-8` }).end(content);
  } catch {
    response.writeHead(500).end();
  }
}).listen(Number(process.env.PORT ?? 3000), "0.0.0.0");

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => server.close());
}
