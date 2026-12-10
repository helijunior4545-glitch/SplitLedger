import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/workspace", ["workspace.html", "text/html"]],
  ["/landing.css", ["landing.css", "text/css"]],
  ["/landing.js", ["landing.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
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
