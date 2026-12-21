import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync,
  type Stats } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { BodyTooLarge, boundedText, completionPath, model, relaySocket as socket, responseLimit,
  runGenerationStage, type relayFailureCodes } from "./diagnostics.ts";

const endpoint = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const bodyLimit = 256 * 1024;

const credentialLimit = 4096;
const secretFileLimit = credentialLimit + 16;

type GatewayCode = "SECRET_MISSING" | "SECRET_UNREADABLE" | "SECRET_NOT_FILE" | "SECRET_READ_FAILED" |
  "SECRET_INVALID_FORMAT" | "RELAY_DIR_MISSING" | "RELAY_DIR_NOT_DIRECTORY" | "RELAY_DIR_WRONG_OWNER" |
  "RELAY_DIR_UNSAFE_MODE" | "RELAY_DIR_NOT_WRITABLE" | "RELAY_DIR_CHECK_FAILED" |
  "RELAY_SOCKET_NOT_OWNED" | "RELAY_PATH_OCCUPIED" | "RELAY_SOCKET_IN_USE" | "RELAY_SOCKET_CHECK_FAILED" |
  "RELAY_SOCKET_CHANGED" | "RELAY_STALE_REMOVE_FAILED" | "RELAY_BIND_DENIED" | "RELAY_BIND_FAILED" |
  "RELAY_SOCKET_CHMOD_FAILED" | "RELAY_SERVER_FAILED" | "GATEWAY_STARTUP_FAILED";

class GatewayError extends Error {
  readonly code: GatewayCode;

  constructor(code: GatewayCode) {
    super(`Gateway: ${code}`);
    this.code = code;
  }
}

export function gatewayErrorCode(error: unknown) {
  return error instanceof GatewayError ? error.code : "GATEWAY_STARTUP_FAILED";
}

function osCode(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function validateKey(key: string) {
  // RFC 6750 bearer-token characters include a dot (e.g. AQ. authorization keys).
  if (key.length < 20 || key.length > credentialLimit || /\s/.test(key) || !/^[A-Za-z0-9._~+/-]+={0,2}$/.test(key)) {
    throw new GatewayError("SECRET_INVALID_FORMAT");
  }
}

function credentialReadError(error: unknown) {
  if (error instanceof GatewayError) return error;
  switch (osCode(error)) {
    case "ENOENT": return new GatewayError("SECRET_MISSING");
    case "EACCES":
    case "EPERM": return new GatewayError("SECRET_UNREADABLE");
    case "EISDIR": return new GatewayError("SECRET_NOT_FILE");
    default: return new GatewayError("SECRET_READ_FAILED");
  }
}

export function readGatewayCredential(path: string, open = openSync, close = closeSync) {
  let fd: number | undefined;
  let outcome: { key: string } | { error: GatewayError };
  let closeFailed = false;
  try {
    fd = open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new GatewayError("SECRET_NOT_FILE");
    // Bound the read, even if the mounted file changes size between checks.
    const buffer = Buffer.alloc(secretFileLimit + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > secretFileLimit) throw new GatewayError("SECRET_INVALID_FORMAT");
    const key = buffer.toString("utf8", 0, used).trim();
    validateKey(key);
    outcome = { key };
  } catch (error) {
    outcome = { error: credentialReadError(error) };
  } finally {
    if (fd !== undefined) {
      try { close(fd); } catch { closeFailed = true; }
    }
  }
  if ("error" in outcome) throw outcome.error;
  if (closeFailed) throw new GatewayError("SECRET_READ_FAILED");
  return outcome.key;
}

function textMessages(messages: unknown) {
  return Array.isArray(messages) && messages.every(message => message &&
    ["system", "developer", "user", "assistant", "tool"].includes(message.role) &&
    (typeof message.content === "string" || (message.role === "assistant" && message.content == null) ||
      (Array.isArray(message.content) && message.content.every((part: { type?: unknown; text?: unknown } | null) =>
        part?.type === "text" && typeof part.text === "string"))));
}

function relayError(status: number, code: typeof relayFailureCodes[number], upstreamStatus?: number) {
  const headers = new Headers({ "content-type": "application/json", "x-archpilot-relay-code": code });
  if (upstreamStatus !== undefined) headers.set("x-archpilot-upstream-status", String(upstreamStatus));
  return new Response(JSON.stringify({ error: { message: code, code } }), { status, headers });
}

export function createModelRelay(key: string, request = globalThis.fetch) {
  validateKey(key);
  let active = 0;
  return async (method: string, path: string, body: AsyncIterable<Uint8Array>) => {
    if (method === "GET" && path === "/v1/models") {
      return Response.json({ object: "list", data: [{ id: model, object: "model" }] });
    }
    if (method !== "POST" || path !== completionPath) return relayError(404, "RELAY_ROUTE");
    if (active >= 2) return relayError(429, "RELAY_BUSY");
    active++;
    let upstreamStatus: number | undefined;
    try {
      let input;
      try { input = JSON.parse(await boundedText(body, bodyLimit)); } catch (failure) {
        if (failure instanceof BodyTooLarge) return relayError(413, "REQUEST_TOO_LARGE");
        return relayError(400, failure instanceof SyntaxError ? "REQUEST_JSON" : "REQUEST_READ_FAILED");
      }
      if (!input || typeof input !== "object" || Array.isArray(input)) return relayError(400, "REQUEST_JSON");
      if (input.model !== model) return relayError(400, "REQUEST_MODEL");
      if (!textMessages(input.messages)) return relayError(400, "REQUEST_MESSAGES");
      if (input.tools !== undefined && (!Array.isArray(input.tools) ||
          input.tools.some((tool: { type?: string } | null) => tool?.type !== "function"))) {
        return relayError(400, "REQUEST_TOOLS");
      }
      if (input.stream !== undefined && typeof input.stream !== "boolean") return relayError(400, "REQUEST_STREAM");
      const payload = { model, messages: input.messages, tools: input.tools, tool_choice: input.tool_choice,
        stream: input.stream, response_format: input.response_format, max_tokens: input.max_tokens };
      const reply = await request(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      upstreamStatus = reply.status;
      if (!reply.ok) {
        await reply.body?.cancel().catch(() => undefined);
        return relayError(reply.status === 401 || reply.status === 403 ? 401 : 502, "UPSTREAM_HTTP", upstreamStatus);
      }
      const contentType = reply.headers.get("content-type")?.split(";", 1)[0];
      if (!reply.body || (contentType !== "text/event-stream" && contentType !== "application/json")) {
        await reply.body?.cancel().catch(() => undefined);
        return relayError(502, "UPSTREAM_CONTENT_TYPE", upstreamStatus);
      }
      const text = await boundedText(reply.body.values(), responseLimit);
      if (text.includes(key)) return relayError(502, "UPSTREAM_RESPONSE_REJECTED", upstreamStatus);
      return new Response(text, { headers: { "content-type": contentType, "x-archpilot-upstream-status": String(upstreamStatus) } });
    } catch (failure) {
      if (failure instanceof BodyTooLarge) return relayError(413, "UPSTREAM_RESPONSE_LIMIT", upstreamStatus);
      const timedOut = failure instanceof Error && (failure.name === "TimeoutError" || failure.name === "AbortError");
      return relayError(timedOut ? 504 : 502, timedOut ? "UPSTREAM_TIMEOUT" : "UPSTREAM_TRANSPORT", upstreamStatus);
    } finally {
      active--;
    }
  };
}

function probeSocket(path: string): Promise<"active" | "stale"> {
  return new Promise((resolve, reject) => {
    const client = createConnection(path);
    client.setTimeout(1000, () => {
      client.destroy();
      reject(new GatewayError("RELAY_SOCKET_CHECK_FAILED"));
    });
    client.once("connect", () => { client.destroy(); resolve("active"); });
    client.once("error", error => {
      client.destroy();
      if (osCode(error) === "ECONNREFUSED") resolve("stale");
      else reject(new GatewayError("RELAY_SOCKET_CHECK_FAILED"));
    });
  });
}

type SocketIO = {
  stat(path: string): Pick<Stats, "isDirectory" | "isSocket" | "uid" | "mode" | "dev" | "ino">;
  access(path: string, mode: number): void;
  unlink(path: string): void;
  probe(path: string): Promise<"active" | "stale">;
};
const socketIO: SocketIO = { stat: lstatSync, access: accessSync, unlink: unlinkSync, probe: probeSocket };

export async function prepareRelaySocket(path: string, uid = process.getuid?.(), io = socketIO) {
  const parent = dirname(path);
  let directory;
  try { directory = io.stat(parent); } catch (error) {
    throw new GatewayError(osCode(error) === "ENOENT" ? "RELAY_DIR_MISSING" : "RELAY_DIR_CHECK_FAILED");
  }
  if (!directory.isDirectory()) throw new GatewayError("RELAY_DIR_NOT_DIRECTORY");
  if (directory.uid !== uid) throw new GatewayError("RELAY_DIR_WRONG_OWNER");
  if (directory.mode & 0o022) throw new GatewayError("RELAY_DIR_UNSAFE_MODE");
  try { io.access(parent, constants.W_OK | constants.X_OK); } catch {
    throw new GatewayError("RELAY_DIR_NOT_WRITABLE");
  }

  let existing;
  try { existing = io.stat(path); } catch (error) {
    if (osCode(error) === "ENOENT") return;
    throw new GatewayError("RELAY_SOCKET_CHECK_FAILED");
  }
  if (!existing.isSocket()) throw new GatewayError("RELAY_PATH_OCCUPIED");
  if (existing.uid !== uid) throw new GatewayError("RELAY_SOCKET_NOT_OWNED");
  if (await io.probe(path).catch(() => { throw new GatewayError("RELAY_SOCKET_CHECK_FAILED"); }) === "active") {
    throw new GatewayError("RELAY_SOCKET_IN_USE");
  }
  // Do not remove an entry that changed while checking whether it was live.
  let current;
  try { current = io.stat(path); } catch (error) {
    if (osCode(error) === "ENOENT") return;
    throw new GatewayError("RELAY_SOCKET_CHECK_FAILED");
  }
  if (!current.isSocket() || current.uid !== uid || current.dev !== existing.dev || current.ino !== existing.ino) {
    throw new GatewayError("RELAY_SOCKET_CHANGED");
  }
  try { io.unlink(path); } catch (error) {
    if (osCode(error) !== "ENOENT") throw new GatewayError("RELAY_STALE_REMOVE_FAILED");
  }
}

export async function bindRelaySocket(server: Server, path: string, setMode = chmodSync) {
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => reject(error);
      server.once("error", failed);
      server.listen(path, () => { server.off("error", failed); resolve(); });
    });
  } catch (error) {
    const code = osCode(error);
    if (code === "EADDRINUSE") throw new GatewayError("RELAY_SOCKET_IN_USE");
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new GatewayError("RELAY_BIND_DENIED");
    throw new GatewayError("RELAY_BIND_FAILED");
  }
  try { setMode(path, 0o660); } catch {
    server.close();
    server.closeAllConnections();
    throw new GatewayError("RELAY_SOCKET_CHMOD_FAILED");
  }
}

function reportGatewayError(error: unknown) {
  console.error(JSON.stringify({ code: gatewayErrorCode(error) }));
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const relay = createModelRelay(readGatewayCredential("/run/secrets/worker_model_key"));
  if (args.length === 1 && args[0] === "upstream-probe") {
    await runGenerationStage("gateway-to-gemini", payload => relay("POST", completionPath, (async function* () {
      yield Buffer.from(payload);
    })()));
    return;
  }
  if (args.length !== 0) throw new GatewayError("GATEWAY_STARTUP_FAILED");
  await prepareRelaySocket(socket);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 },
    async (input: IncomingMessage, output: ServerResponse) => {
      const response = await relay(input.method ?? "", input.url ?? "", input);
      output.writeHead(response.status, Object.fromEntries(response.headers));
      output.end(await response.text());
    });
  server.setTimeout(60_000, connection => connection.destroy());
  server.maxConnections = 8;
  // The socket starts with no broader access than 0660, even before chmod runs.
  process.umask(0o117);
  await bindRelaySocket(server, socket);
  server.on("error", () => {
    reportGatewayError(new GatewayError("RELAY_SERVER_FAILED"));
    server.close();
    server.closeAllConnections();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(reportGatewayError);
}
