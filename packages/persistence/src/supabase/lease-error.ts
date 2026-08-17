type DatabaseError = Error & { code?: string };

export class QueueLeaseLostError extends Error {
  constructor(options?: ErrorOptions) {
    super("Queue lease lost", options);
    this.name = "QueueLeaseLostError";
  }
}

export function translateQueueLeaseError(error: unknown): never {
  const databaseError = error as DatabaseError;
  if (
    databaseError instanceof Error &&
    databaseError.code === "55000" &&
    databaseError.message.includes("queue lease lost")
  ) {
    throw new QueueLeaseLostError({ cause: databaseError });
  }
  throw error;
}
