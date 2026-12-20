import { hasCode } from "./skills.ts";

/** The part of a Node write stream (`process.stdout`) a line writer uses. */
export type OutStream = {
  write(chunk: string, callback: (error?: Error | null) => void): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
};

export type LineWriter = {
  write: (line: string) => void;
  /** Resolves once every line written so far reached the stream or failed. */
  flush: () => Promise<void>;
  /** True when a write failed with an error other than EPIPE. */
  failed: () => boolean;
};

/**
 * A line writer for `stream` that survives a reader that went away, as in
 * `npx upstairs team accept --all | head -1`: the first failed write closes
 * it, every later line is dropped, and the command goes on and finishes its
 * file writes. EPIPE stays silent. Any other error, such as a full disk,
 * marks the writer as failed, so `exitCode` turns a 0 into a 1; it prints
 * nothing, since the output is what failed.
 */
export function lineWriter(stream: OutStream): LineWriter {
  let open = true;
  let failed = false;
  const stop = (error: unknown): void => {
    open = false;
    // A write after the stream broke fails with ERR_STREAM_DESTROYED; the
    // error that broke it arrives on its own, through `error` or a callback.
    if (!hasCode(error, "EPIPE", "ERR_STREAM_DESTROYED")) failed = true;
  };
  stream.on("error", stop);
  const settled = (error?: Error | null): void => {
    if (error !== undefined && error !== null) stop(error);
  };
  return {
    write: (line) => {
      if (open) stream.write(`${line}\n`, settled);
    },
    // Pipes can be asynchronous (macOS); wait for the output before exiting.
    flush: () =>
      open
        ? new Promise((done) =>
            stream.write("", (error) => {
              settled(error);
              done();
            }),
          )
        : Promise.resolve(),
    failed: () => failed,
  };
}

/** The exit code: `code`, or 1 when it is 0 and a writer failed with more than EPIPE. */
export function exitCode(code: number, writers: LineWriter[]): number {
  return code === 0 && writers.some((w) => w.failed()) ? 1 : code;
}
