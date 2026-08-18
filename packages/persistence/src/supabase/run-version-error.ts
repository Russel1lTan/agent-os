type DatabaseError = Error & { code?: string };

export class RunVersionConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super("Run version conflict", options);
    this.name = "RunVersionConflictError";
  }
}

export function translateRunVersionError(error: unknown): never {
  const databaseError = error as DatabaseError;
  if (
    databaseError instanceof Error
    && databaseError.code === "40001"
    && databaseError.message.includes("run version mismatch")
  ) {
    throw new RunVersionConflictError({ cause: databaseError });
  }
  throw error;
}
