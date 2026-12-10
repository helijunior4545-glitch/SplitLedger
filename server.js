import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createPreprodReader, loadSettlementValidator } from "./lib/preprod.js";
import { parseReceiptRequest, ReceiptError, verifyReceipt } from "./lib/receipt.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/workspace", ["workspace.html", "text/html"]],
  ["/landing.css", ["landing.css", "text/css"]],
  ["/landing.js", ["landing.js", "text/javascript"]],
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

createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  const path = request.url.split("?")[0];
  if (path === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  if (path === "/api/receipt") {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    try {
      const params = new URL(request.url, "http://localhost").searchParams;
      const input = parseReceiptRequest(params);
      const chain = createPreprodReader(process.env.BLOCKFROST_PROJECT_ID);
      const validator = await loadSettlementValidator();
      const receipt = await verifyReceipt(input, chain, validator);
      response.writeHead(200).end(JSON.stringify(receipt));
    } catch (error) {
      const known = error instanceof ReceiptError;
      response.writeHead(known ? error.status : 502).end(JSON.stringify({
        error: known ? error.message : "Preprod returned unexpected verification data.",
      }));
    }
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
