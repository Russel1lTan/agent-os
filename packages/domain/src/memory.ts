export type MemoryScopeRef =
  | { type: "global" }
  | { type: "agent"; id: string }
  | { type: "team"; id: string };

export type MemoryItem = {
  id: string;
  ownerId: string;
  scope: MemoryScopeRef;
  summary: string;
  tags: string[];
  sourceRunId: string;
  importance: number;
  tokenEstimate: number;
  createdAt: string;
  lastAccessedAt: string;
  archivedAt: string | null;
  version: number;
};

export type RetrievalRequest = {
  ownerId: string;
  allowedScopes: MemoryScopeRef[];
  queryTerms: string[];
  plannedInputTokens: number;
  budgetPercent?: number;
  now: string;
};

export type RejectionReason =
  | "budget_exceeded"
  | "scope_mismatch"
  | "duplicate"
  | "irrelevant";

export type RetrievalResult = {
  selected: MemoryItem[];
  rejected: Array<{ id: string; reason: RejectionReason }>;
  candidateCount: number;
  budgetTokens: number;
  usedTokens: number;
};

const DEFAULT_MEMORY_BUDGET_PERCENT = 15;

export function estimateMemoryTokens(content: string): number {
  return new TextEncoder().encode(content).length;
}

function normalizeText(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

function scopesMatch(left: MemoryScopeRef, right: MemoryScopeRef): boolean {
  if (left.type !== right.type) {
    return false;
  }

  if (left.type === "global" && right.type === "global") {
    return true;
  }

  return "id" in left && "id" in right && left.id === right.id;
}

function lexicalRelevance(item: MemoryItem, queryTerms: string[]): number {
  const terms = [...new Set(queryTerms.map(normalizeText).filter(Boolean))];
  if (terms.length === 0) {
    return 0;
  }

  const haystack = normalizeText(`${item.summary} ${item.tags.join(" ")}`);
  const matches = terms.filter((term) => haystack.includes(term)).length;
  return matches / terms.length;
}

function recencyScore(item: MemoryItem, now: string): number {
  const elapsed = Math.max(
    0,
    new Date(now).getTime() - new Date(item.lastAccessedAt).getTime(),
  );
  const ageDays = elapsed / 86_400_000;
  return Math.max(0, 1 - ageDays / 365);
}

export function calculateMemoryBudget(
  plannedInputTokens: number,
  budgetPercent = DEFAULT_MEMORY_BUDGET_PERCENT,
): number {
  return Math.floor(plannedInputTokens * (budgetPercent / 100));
}

export function selectMemories(
  items: MemoryItem[],
  request: RetrievalRequest,
): RetrievalResult {
  const rejected: RetrievalResult["rejected"] = [];
  const scoped: MemoryItem[] = [];

  for (const item of items) {
    const isAllowed = request.allowedScopes.some((scope) =>
      scopesMatch(scope, item.scope),
    );

    if (
      item.ownerId !== request.ownerId ||
      item.archivedAt !== null ||
      !isAllowed
    ) {
      rejected.push({ id: item.id, reason: "scope_mismatch" });
      continue;
    }

    scoped.push(item);
  }

  const unique: Array<{ item: MemoryItem; relevance: number }> = [];
  const summaries = new Set<string>();

  for (const item of scoped) {
    const relevance = lexicalRelevance(item, request.queryTerms);
    if (relevance === 0) {
      rejected.push({ id: item.id, reason: "irrelevant" });
      continue;
    }

    const normalizedSummary = normalizeText(item.summary);
    if (summaries.has(normalizedSummary)) {
      rejected.push({ id: item.id, reason: "duplicate" });
      continue;
    }

    summaries.add(normalizedSummary);
    unique.push({ item, relevance });
  }

  unique.sort((left, right) => {
    const leftScore =
      0.55 * left.relevance +
      0.3 * left.item.importance +
      0.15 * recencyScore(left.item, request.now);
    const rightScore =
      0.55 * right.relevance +
      0.3 * right.item.importance +
      0.15 * recencyScore(right.item, request.now);

    return rightScore - leftScore || left.item.id.localeCompare(right.item.id);
  });

  const budgetTokens = calculateMemoryBudget(
    request.plannedInputTokens,
    request.budgetPercent,
  );
  const selected: MemoryItem[] = [];
  let usedTokens = 0;

  for (const { item } of unique) {
    if (usedTokens + item.tokenEstimate > budgetTokens) {
      rejected.push({ id: item.id, reason: "budget_exceeded" });
      continue;
    }

    selected.push(item);
    usedTokens += item.tokenEstimate;
  }

  return {
    selected,
    rejected,
    candidateCount: scoped.length,
    budgetTokens,
    usedTokens,
  };
}
