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
  const sql = postgres(connectionString, {
    max: maxConnections,
    prepare: false,
  });

  return {
    async query<T extends Record<string, unknown>>(
      text: string,
      parameters: readonly unknown[] = [],
      options: SqlQueryOptions = {},
    ): Promise<readonly T[]> {
      if (options.signal?.aborted) throw options.signal.reason;

      const pending = sql.unsafe<T[]>(text, [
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
        cancellationCleanup = new Promise<void>((resolveCleanup) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            resolveCleanup();
          };
          const timeout = setTimeout(() => {
            void sql.end({ timeout: 0 }).catch(() => undefined);
            finish();
          }, CANCELLATION_SETTLEMENT_GRACE_MS);
          void pending.then(finish, finish);
        });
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
      await sql.end();
    },
  };
}
