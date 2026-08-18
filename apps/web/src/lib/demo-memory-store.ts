import type { MemoryScopeRef } from "@agent-os/domain";

export type DemoMemoryRecord = {
  id: string;
  ownerId: string;
  summary: string;
  tags: string[];
  importance: number;
  scope: MemoryScopeRef;
  sourceRunId: string;
  createdAt: string;
};

export type DemoRetrievalRecord = {
  ownerId: string;
  runId: string;
  stepId: string | null;
  requestKey: string;
  attemptIndex: number;
  outcome: "succeeded" | "schema_invalid" | "policy" | "provider_error";
  queryTerms: string[];
  candidateCount: number;
  selectedMemoryIds: string[];
  rejectionReasons: Array<{ id: string; reason: string }>;
  memoryTokens: number;
  taskTokens: number;
  durationMs: number;
  createdAt: string;
};

type DemoMemoryState = {
  memories: Map<string, DemoMemoryRecord>;
  retrievals: DemoRetrievalRecord[];
};
const state = ((
  globalThis as typeof globalThis & {
    __agentOsDemoMemoryState?: DemoMemoryState;
  }
).__agentOsDemoMemoryState ??= { memories: new Map(), retrievals: [] });

export function saveDemoMemory(memory: DemoMemoryRecord) {
  state.memories.set(memory.id, structuredClone(memory));
}
export function listDemoMemories(ownerId: string) {
  return [...state.memories.values()]
    .filter((memory) => memory.ownerId === ownerId)
    .map((memory) => structuredClone(memory));
}
export function saveDemoRetrieval(log: DemoRetrievalRecord) {
  state.retrievals.push(structuredClone(log));
}
export function listDemoRetrievals(ownerId: string) {
  return state.retrievals
    .filter((log) => log.ownerId === ownerId)
    .map((log) => structuredClone(log));
}
