import postgres from "postgres";

export interface SqlExecutor {
  query<T extends Record<string, unknown>>(
    text: string,
    parameters?: readonly unknown[],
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
    ): Promise<readonly T[]> {
      return sql.unsafe<T[]>(
        text,
        [...parameters] as postgres.ParameterOrJSON<never>[],
      );
    },
    async close(): Promise<void> {
      await sql.end();
    },
  };
}
