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
      const onAbort = () => pending.cancel();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        return await pending;
      } finally {
        options.signal?.removeEventListener("abort", onAbort);
      }
    },
    async close(): Promise<void> {
      await sql.end();
    },
  };
}
