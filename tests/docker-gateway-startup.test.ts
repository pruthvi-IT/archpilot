import { closeSync, openSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { bindRelaySocket, createModelRelay, gatewayErrorCode, prepareRelaySocket,
  readGatewayCredential } from "../src/docker-worker/gateway.js";

const aqFixture = `AQ.${"synthetic.segment_".repeat(30)}abc`;
const socket = join("relay", "model.sock");
const directory = { isDirectory: () => true, isSocket: () => false, uid: 1000, mode: 0o755, dev: 3, ino: 1 };
const stale = { ...directory, isDirectory: () => false, isSocket: () => true, ino: 2 };
const osError = (code: string) => Object.assign(new Error(`raw details: ${aqFixture}`), { code });

function socketIO() {
  return {
    stat: vi.fn((path: string) => path === dirname(socket) ? directory : stale),
    access: vi.fn(), unlink: vi.fn(), probe: vi.fn<() => Promise<"active" | "stale">>().mockResolvedValue("stale")
  };
}

it("reads a bounded secret file and preserves a long dotted AQ authorization key in the bearer header", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-relay-key-"));
  const file = join(root, "synthetic.txt");
  try {
    await expect(Promise.resolve().then(() => readGatewayCredential(file))).rejects.toThrow("SECRET_MISSING");
    await writeFile(file, `${aqFixture}\r\n`);
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [] }));
    const relay = createModelRelay(readGatewayCredential(file), request);
    async function* body() { yield Buffer.from('{"model":"gemini-3.5-flash-lite","messages":[]}'); }
    expect((await relay("POST", "/v1/chat/completions", body())).status).toBe(200);
    expect(request.mock.calls[0][1]?.headers).toMatchObject({ authorization: `Bearer ${aqFixture}` });

    await writeFile(file, `AQ.${"x".repeat(8200)}`);
    expect(() => readGatewayCredential(file)).toThrow("SECRET_INVALID_FORMAT");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["AQ.bad", `${aqFixture}\r\nInjected: value`, `${aqFixture}:`, `${aqFixture}\n`])(
  "rejects malformed credentials before constructing a request", bad => {
    expect(() => createModelRelay(bad)).toThrow(/^Gateway: SECRET_INVALID_FORMAT$/);
  });

it.each([["EACCES", "SECRET_UNREADABLE"], ["EPERM", "SECRET_UNREADABLE"], ["EIO", "SECRET_READ_FAILED"],
  ["EISDIR", "SECRET_NOT_FILE"]])("sanitizes secret open failure %s", (errno, outcome) => {
  expect(() => readGatewayCredential("sensitive-fixture-path", () => { throw osError(errno); }))
    .toThrow(new RegExp(`^Gateway: ${outcome}$`));
  expect(gatewayErrorCode(osError(errno))).toBe("GATEWAY_STARTUP_FAILED");
});

it("preserves the primary credential failure and fails closed on a standalone close failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-relay-close-"));
  const file = join(root, "synthetic.txt");
  const close = vi.fn((fd: number) => { closeSync(fd); throw osError("EIO"); });
  try {
    await writeFile(file, "bad");
    expect(() => readGatewayCredential(file, openSync, close)).toThrow(/^Gateway: SECRET_INVALID_FORMAT$/);
    await writeFile(file, aqFixture);
    expect(() => readGatewayCredential(file, openSync, close)).toThrow(/^Gateway: SECRET_READ_FAILED$/);
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("can start with no pre-existing socket and removes only a confirmed stale, owned socket", async () => {
  const io = socketIO();
  io.stat.mockReturnValueOnce(directory).mockImplementationOnce(() => { throw osError("ENOENT"); });
  await prepareRelaySocket(socket, 1000, io);
  expect(io.unlink).not.toHaveBeenCalled();
  expect(io.probe).not.toHaveBeenCalled();
  await prepareRelaySocket(socket, 1000, io);
  expect(io.probe).toHaveBeenCalledExactlyOnceWith(socket);
  expect(io.unlink).toHaveBeenCalledExactlyOnceWith(socket);
});

it.each([[
  { ...directory, uid: 0 }, "RELAY_DIR_WRONG_OWNER"
], [{ ...directory, mode: 0o775 }, "RELAY_DIR_UNSAFE_MODE"], [stale, "RELAY_DIR_NOT_DIRECTORY"]])(
  "refuses unsuitable relay directories before checking the socket", async (entry, code) => {
    const io = socketIO();
    io.stat.mockReturnValueOnce(entry);
    await expect(prepareRelaySocket(socket, 1000, io)).rejects.toMatchObject({ code });
    expect(io.unlink).not.toHaveBeenCalled();
  });

it("distinguishes missing and unwritable relay mounts without leaking system diagnostics", async () => {
  const io = socketIO();
  io.stat.mockImplementationOnce(() => { throw osError("ENOENT"); });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toThrow(/^Gateway: RELAY_DIR_MISSING$/);
  io.access.mockImplementationOnce(() => { throw osError("EROFS"); });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toThrow(/^Gateway: RELAY_DIR_NOT_WRITABLE$/);
});

it("preserves active, unexpected, foreign-owned, and replaced socket entries", async () => {
  const io = socketIO();
  io.probe.mockResolvedValueOnce("active");
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toMatchObject({ code: "RELAY_SOCKET_IN_USE" });
  io.stat.mockReturnValueOnce(directory).mockReturnValueOnce({ ...stale, isSocket: () => false });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toMatchObject({ code: "RELAY_PATH_OCCUPIED" });
  io.stat.mockReturnValueOnce(directory).mockReturnValueOnce({ ...stale, uid: 0 });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toMatchObject({ code: "RELAY_SOCKET_NOT_OWNED" });
  io.stat.mockReturnValueOnce(directory).mockReturnValueOnce(stale).mockReturnValueOnce({ ...stale, ino: 7 });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toMatchObject({ code: "RELAY_SOCKET_CHANGED" });
  expect(io.unlink).not.toHaveBeenCalled();
});

it("reports socket probe and stale-unlink failures without exposing raw diagnostics", async () => {
  const io = socketIO();
  io.probe.mockRejectedValueOnce(osError("EACCES"));
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toThrow(/^Gateway: RELAY_SOCKET_CHECK_FAILED$/);
  expect(io.unlink).not.toHaveBeenCalled();
  io.unlink.mockImplementationOnce(() => { throw osError("EROFS"); });
  await expect(prepareRelaySocket(socket, 1000, io)).rejects.toThrow(/^Gateway: RELAY_STALE_REMOVE_FAILED$/);
});

it.each([["EADDRINUSE", "RELAY_SOCKET_IN_USE"], ["EACCES", "RELAY_BIND_DENIED"], ["EIO", "RELAY_BIND_FAILED"]])(
  "classifies asynchronous listen failure %s", async (errno, code) => {
    const server = createServer();
    vi.spyOn(server, "listen").mockImplementation(() => {
      queueMicrotask(() => server.emit("error", osError(errno)));
      return server;
    });
    const setMode = vi.fn();
    await expect(bindRelaySocket(server, socket, setMode)).rejects.toMatchObject({ code, message: `Gateway: ${code}` });
    expect(setMode).not.toHaveBeenCalled();
  });

it("applies 0660 after listen and closes the server if chmod fails", async () => {
  const server = createServer();
  vi.spyOn(server, "listen").mockImplementation((_, listening) => {
    queueMicrotask(() => listening?.());
    return server;
  });
  const close = vi.spyOn(server, "close");
  const setMode = vi.fn();
  await bindRelaySocket(server, socket, setMode);
  expect(setMode).toHaveBeenCalledExactlyOnceWith(socket, 0o660);
  setMode.mockImplementationOnce(() => { throw osError("EPERM"); });
  await expect(bindRelaySocket(server, socket, setMode)).rejects.toThrow(/^Gateway: RELAY_SOCKET_CHMOD_FAILED$/);
  expect(close).toHaveBeenCalledOnce();
});
