import { mkdtempSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { closeIfClientLeft, messageMediaCacheControl } from "./personal-media.ts";

const saved = process.env[ONE_CHAT_ENV];
afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

describe("messageMediaCacheControl", () => {
  it("lets only the fetching client keep a photo for 30 days with one chat on", () => {
    process.env[ONE_CHAT_ENV] = "1";
    expect(messageMediaCacheControl()).toBe("private, max-age=2592000, immutable");
  });

  it("keeps upstream's no-store without one chat", () => {
    delete process.env[ONE_CHAT_ENV];
    expect(messageMediaCacheControl()).toBe("private, no-store");
  });
});

describe("closeIfClientLeft", () => {
  it("closes the file when the client hung up while it was opening", async () => {
    process.env[ONE_CHAT_ENV] = "1";
    const file = join(mkdtempSync(join(tmpdir(), "omb-media-")), "photo.png");
    writeFileSync(file, Buffer.alloc(3_000_000, 1));
    const result = new Promise<{ fd: number }>((resolve) => {
      const server = http.createServer((req, res) => {
        req.socket.once("close", async () => {
          const handle = await open(file);
          res.writeHead(200);
          const stream = handle.createReadStream({ autoClose: true });
          res.on("close", () => stream.destroy());
          closeIfClientLeft(stream, res);
          stream.pipe(res);
          stream.once("close", () => { server.close(); resolve({ fd: handle.fd }); });
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const request = http.get({ host: "127.0.0.1", port: (server.address() as AddressInfo).port });
        request.on("error", () => undefined);
        setTimeout(() => request.destroy(), 20);
      });
    });
    expect((await result).fd).toBe(-1);
  });
});
