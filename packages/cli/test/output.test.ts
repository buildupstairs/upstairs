import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { exitCode, lineWriter, type OutStream } from "../src/output.ts";

function failure(code: string): Error {
  return Object.assign(new Error(`write ${code}`), { code });
}

/**
 * A stream whose writes succeed until `failAt` (0-based); from then on every
 * write fails with `error`, and the stream emits it once, as Node's streams do.
 */
function fakeStream(failAt: number, error: Error): OutStream & { written: string[] } {
  const events = new EventEmitter();
  const written: string[] = [];
  let calls = 0;
  let emitted = false;
  return {
    written,
    on: (event, listener) => events.on(event, listener),
    write: (chunk, callback) => {
      const at = calls;
      calls += 1;
      if (at < failAt) {
        written.push(chunk);
        queueMicrotask(() => callback(null));
        return true;
      }
      // After the first failure, Node fails later writes with ERR_STREAM_DESTROYED.
      const reason = emitted ? failure("ERR_STREAM_DESTROYED") : error;
      process.nextTick(() => callback(reason));
      if (!emitted) {
        emitted = true;
        process.nextTick(() => events.emit("error", error));
      }
      return false;
    },
  };
}

describe("lineWriter", () => {
  it("writes each line with a newline and keeps the exit code", async () => {
    const stream = fakeStream(Infinity, failure("EIO"));
    const out = lineWriter(stream);
    out.write("one");
    out.write("two");
    await out.flush();
    expect(stream.written).toEqual(["one\n", "two\n", ""]);
    expect(out.failed()).toBe(false);
    expect(exitCode(0, [out])).toBe(0);
  });

  it("stays silent on EPIPE and keeps exit code 0", async () => {
    const stream = fakeStream(1, failure("EPIPE"));
    const out = lineWriter(stream);
    out.write("one");
    out.write("two");
    out.write("three");
    await out.flush();
    // Let the error event arrive, then write once more.
    await new Promise((done) => setImmediate(done));
    out.write("four");
    await out.flush();
    expect(stream.written).toEqual(["one\n"]);
    expect(out.failed()).toBe(false);
    expect(exitCode(0, [out])).toBe(0);
  });

  it("turns exit code 0 into 1 on any other write error", async () => {
    for (const code of ["ENOSPC", "EIO", "EBADF"]) {
      const stream = fakeStream(0, failure(code));
      const out = lineWriter(stream);
      out.write("one");
      out.write("two");
      await out.flush();
      expect(stream.written, code).toEqual([]);
      expect(out.failed(), code).toBe(true);
      expect(exitCode(0, [lineWriter(fakeStream(Infinity, failure("EIO"))), out]), code).toBe(1);
    }
  });

  it("finds an error that only the error event reports", async () => {
    const events = new EventEmitter();
    const stream: OutStream = {
      on: (event, listener) => events.on(event, listener),
      write: (_chunk, callback) => {
        queueMicrotask(() => callback(null));
        return true;
      },
    };
    const out = lineWriter(stream);
    events.emit("error", failure("EIO"));
    out.write("lost");
    await out.flush();
    expect(out.failed()).toBe(true);
  });

  it("keeps a non-zero exit code as it is", async () => {
    const out = lineWriter(fakeStream(0, failure("ENOSPC")));
    out.write("one");
    await out.flush();
    expect(exitCode(2, [out])).toBe(2);
    expect(exitCode(1, [out])).toBe(1);
  });
});
