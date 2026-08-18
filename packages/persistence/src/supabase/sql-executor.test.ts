import { afterEach, describe, expect, it, vi } from "vitest";

const postgresMock = vi.hoisted(() => vi.fn());

vi.mock("postgres", () => ({ default: postgresMock }));

import { createPostgresExecutor } from "./sql-executor.js";

function cancellable<T>(promise: Promise<T>, cancel = vi.fn()) {
  return Object.assign(promise, { cancel });
}

describe("createPostgresExecutor", () => {
  afterEach(() => {
    vi.useRealTimers();
    postgresMock.mockReset();
  });

  it("recycles the shared pool when an aborted query misses the cancellation grace", async () => {
    vi.useFakeTimers();
    const neverSettles = cancellable(
      new Promise<readonly Record<string, unknown>[]>(() => undefined),
    );
    const firstClient = {
      unsafe: vi.fn(() => neverSettles),
      end: vi.fn(async () => undefined),
    };
    const secondClient = {
      unsafe: vi.fn(() => cancellable(Promise.resolve([{ ok: true }]))),
      end: vi.fn(async () => undefined),
    };
    postgresMock
      .mockReturnValueOnce(firstClient)
      .mockReturnValueOnce(secondClient);

    const executor = createPostgresExecutor("postgresql://example.test/db", 1);
    const controller = new AbortController();
    const abortedQuery = executor.query("select pg_sleep(60)", [], {
      signal: controller.signal,
    });
    const rejection = expect(abortedQuery).rejects.toThrow("lease stopped");

    controller.abort(new Error("lease stopped"));
    await vi.advanceTimersByTimeAsync(1_000);
    await rejection;

    expect(firstClient.end).toHaveBeenCalledWith({ timeout: 0 });
    await expect(executor.query("select 1 as ok")).resolves.toEqual([
      { ok: true },
    ]);
    expect(postgresMock).toHaveBeenCalledTimes(2);

    await executor.close();
    expect(secondClient.end).toHaveBeenCalledOnce();
  });
});
