import postgres from "postgres";

export type SqlQueryOptions = Readonly<{ signal?: AbortSignal }>;

export interface SqlExecutor {
  query<T extends Record<string, unknown>>(
    text: string,
    parameters?: readonly unknown[],
    options?: SqlQueryOptions,
  ): Promise<readonly T[]>;
}

export interface CloseableSqlExecutor extends SqlExecutor {
  close(): Promise<void>;
}

const CANCELLATION_SETTLEMENT_GRACE_MS = 1_000;

export function createPostgresExecutor(
  connectionString: string,
  maxConnections = 5,
): CloseableSqlExecutor {
  const createClient = () =>
    postgres(connectionString, {
      max: maxConnections,
      prepare: false,
    });
  let sql = createClient();
  let recycleTask: Promise<void> | undefined;
  let activeClientEnded = false;
  let closed = false;

  const recycleClient = (staleClient: typeof sql): Promise<void> => {
    if (recycleTask !== undefined) return recycleTask;
    if (sql !== staleClient) return Promise.resolve();

    const recycling = (async () => {
      try {
        await staleClient.end({ timeout: 0 });
      } finally {
        if (sql === staleClient) {
          activeClientEnded = true;
          if (!closed) {
            sql = createClient();
            activeClientEnded = false;
          }
        }
      }
    })();
    const tracked = recycling.finally(() => {
      if (recycleTask === tracked) recycleTask = undefined;
    });
    recycleTask = tracked;
    return tracked;
  };

  return {
    async query<T extends Record<string, unknown>>(
      text: string,
      parameters: readonly unknown[] = [],
      options: SqlQueryOptions = {},
    ): Promise<readonly T[]> {
      if (recycleTask !== undefined) await recycleTask;
      if (closed) throw new Error("SQL executor is closed");
      if (options.signal?.aborted) throw options.signal.reason;

      const queryClient = sql;
      const pending = queryClient.unsafe<T[]>(text, [
        ...parameters,
      ] as postgres.ParameterOrJSON<never>[]);
      let cancellationCleanup: Promise<void> | undefined;
      let rejectAborted!: (reason: unknown) => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAborted = reject;
      });
      const onAbort = () => {
        pending.cancel();
        rejectAborted(
          options.signal?.reason ?? new Error("SQL query was aborted"),
        );
        cancellationCleanup = new Promise<void>(
          (resolveCleanup, rejectCleanup) => {
            let settled = false;
            let forced = false;
            const finish = (error?: unknown) => {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              if (error === undefined) resolveCleanup();
              else rejectCleanup(error);
            };
            const timeout = setTimeout(() => {
              forced = true;
              void recycleClient(queryClient).then(
                () => finish(),
                (error: unknown) => finish(error),
              );
            }, CANCELLATION_SETTLEMENT_GRACE_MS);
            const finishNormally = () => {
              if (!forced) finish();
            };
            void pending.then(finishNormally, finishNormally);
          },
        );
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        return await Promise.race([pending, aborted]);
      } finally {
        options.signal?.removeEventListener("abort", onAbort);
        await cancellationCleanup;
      }
    },
    async close(): Promise<void> {
      closed = true;
      await recycleTask;
      if (!activeClientEnded) {
        await sql.end();
        activeClientEnded = true;
      }
    },
  };
}
