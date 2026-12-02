import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";

export const INGRESS_PREFIX = "/api/hassio_ingress/TESTTOKEN";
export const PANEL_PREFIX = "/addon";

const fakeHaHtml = readFileSync(new URL("./fake-ha.html", import.meta.url), "utf8");

export function startIngressProxy({ listenPort, upstreamPort }) {
  const leaks = [];
  const upstreamHost = `127.0.0.1:${upstreamPort}`;

  const upstreamHeaders = (req) => {
    const headers = { ...req.headers };
    headers["x-ingress-path"] = INGRESS_PREFIX;
    headers["x-forwarded-host"] = req.headers.host ?? "";
    headers["x-forwarded-proto"] = "http";
    headers.host = upstreamHost;
    return headers;
  };

  const route = (url) => {
    const path = url.split("?")[0];
    if (path === PANEL_PREFIX || path.startsWith(`${PANEL_PREFIX}/`)) return "panel";
    if (path === INGRESS_PREFIX || path.startsWith(`${INGRESS_PREFIX}/`)) return "ingress";
    return "leak";
  };

  const stripped = (url) => url.slice(INGRESS_PREFIX.length) || "/";

  const server = http.createServer((req, res) => {
    const kind = route(req.url);
    if (kind === "panel") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(fakeHaHtml.replaceAll("__INGRESS_PREFIX__", INGRESS_PREFIX).replaceAll("__PANEL_PREFIX__", PANEL_PREFIX));
      return;
    }
    if (kind === "leak") {
      leaks.push(`${req.method} ${req.url}`);
      res.writeHead(404);
      res.end();
      return;
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: upstreamPort, method: req.method, path: stripped(req.url), headers: upstreamHeaders(req) },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  server.on("upgrade", (req, socket, head) => {
    if (route(req.url) !== "ingress") {
      leaks.push(`WS ${req.url}`);
      socket.destroy();
      return;
    }
    const upstream = net.connect(upstreamPort, "127.0.0.1", () => {
      const headers = upstreamHeaders(req);
      const lines = [`${req.method} ${stripped(req.url)} HTTP/1.1`];
      for (const [name, value] of Object.entries(headers)) {
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  return new Promise((resolve) => {
    server.listen(listenPort, "127.0.0.1", () =>
      resolve({
        leaks,
        close: () => new Promise((done) => server.close(() => done())),
        closeAll: () => server.closeAllConnections(),
      }),
    );
  });
}
