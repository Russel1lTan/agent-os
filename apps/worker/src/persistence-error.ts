type DatabaseError = Error & { code?: string };

const TRANSIENT_DATABASE_CODES = new Set([
  "40001",
  "40P01",
  "53300",
  "57P01",
  "57P02",
  "57P03",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
]);

export class TransientPersistenceError extends Error {
  readonly retryable = true;

  constructor(options?: ErrorOptions) {
    super("Transient persistence failure", options);
    this.name = "TransientPersistenceError";
  }
}

export function translateTransientPersistenceError(error: unknown): never {
  const databaseError = error as DatabaseError;
  if (databaseError instanceof Error) {
    const code = databaseError.code ?? "";
    const transportMessage =
      /connection (?:closed|ended|terminated)|socket|network|timeout/iu.test(
        databaseError.message,
      );
    if (
      code.startsWith("08") ||
      TRANSIENT_DATABASE_CODES.has(code) ||
      transportMessage
    ) {
      throw new TransientPersistenceError({ cause: databaseError });
    }
  }
  throw error;
}
