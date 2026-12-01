import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const MAX_BODY_BYTES = 1_000_000;

export interface HttpOptions {
  /** Builds a fresh, fully-registered server for each request. */
  createServer: () => McpServer;
  port: number;
  host: string;
  /** When set, every /mcp request must send `Authorization: Bearer <token>`. */
  authToken?: string;
  version: string;
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}) {
  json(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Serves the MCP server over Streamable HTTP (POST /mcp), stateless: each
 * request gets its own server + transport, so there is no session affinity and
 * it can sit behind a gateway or load balancer. GET/DELETE on /mcp return 405
 * (no server-initiated streams or sessions in stateless mode). GET /healthz is
 * a liveness probe.
 */
export async function startHttpServer(opts: HttpOptions): Promise<void> {
  const httpServer = createHttpServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];

    if (path === "/healthz" && req.method === "GET") {
      return json(res, 200, { status: "ok", name: "scaledown-migration-agent", version: opts.version });
    }

    if (path !== "/mcp") return json(res, 404, { error: "not found" });

    if (opts.authToken && !authorized(req, opts.authToken)) {
      return json(res, 401, { error: "unauthorized" }, { "www-authenticate": 'Bearer realm="scaledown-migration-agent"' });
    }

    if (req.method !== "POST") {
      return jsonRpcError(res, 405, -32000, "Method not allowed.", { allow: "POST" });
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch (err) {
      const tooLarge = err instanceof Error && err.message === "body too large";
      return jsonRpcError(res, tooLarge ? 413 : 400, tooLarge ? -32000 : -32700, tooLarge ? "Request body too large." : "Parse error: invalid JSON.");
    }

    const server = opts.createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      console.error("ScaleDown migration agent: request failed:", err);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error.");
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(opts.port, opts.host, () => resolve());
  });
  // stderr, like everything else here: stdout is reserved for the stdio transport.
  console.error(
    `ScaleDown migration agent ${opts.version} listening on http://${opts.host}:${opts.port}/mcp` +
      (opts.authToken ? " (bearer auth required)" : " (no auth)"),
  );
}
