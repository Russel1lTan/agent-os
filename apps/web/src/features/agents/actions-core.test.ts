import { AgentSchema, type Agent } from "@agent-os/domain";
import { describe, expect, it } from "vitest";

import {
  createAgentMutations,
  type AgentDefinitionRepository,
} from "./actions-core";

const OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_OWNER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const COPY_ID = "22222222-2222-4222-8222-222222222222";

function agent(ownerId = OWNER_ID): Agent {
  return AgentSchema.parse({
    id: AGENT_ID,
    ownerId,
    name: "Researcher",
    avatar: "R",
    description: "Finds reliable sources",
    systemPrompt: "Research the assigned question.",
    model: {
      provider: "openai",
      model: "gpt-5.4-mini",
      temperature: 0.2,
      maxOutputTokens: 2_000,
    },
    memoryPolicy: {
      allowedScopes: ["agent", "team"],
      budgetPercent: 15,
    },
    skillLinks: [],
    archivedAt: null,
  });
}

class InMemoryAgentRepository implements AgentDefinitionRepository {
  readonly records = new Map<string, Agent>();

  constructor(seed: Agent[]) {
    for (const record of seed)
      this.records.set(record.id, structuredClone(record));
  }

  async findById(ownerId: string, id: string) {
    const record = this.records.get(id);
    return record?.ownerId === ownerId ? structuredClone(record) : null;
  }

  async list(ownerId: string, archived: boolean) {
    return [...this.records.values()]
      .filter(
        (record) =>
          record.ownerId === ownerId && Boolean(record.archivedAt) === archived,
      )
      .map((record) => structuredClone(record));
  }

  async save(record: Agent) {
    this.records.set(record.id, structuredClone(record));
    return structuredClone(record);
  }
}

describe("agent definition mutations", () => {
  it("creates from validated fields and derives owner from the session", async () => {
    const repository = new InMemoryAgentRepository([]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => AGENT_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });
    const input = new FormData();
    input.set("ownerId", OTHER_OWNER_ID);
    input.set("name", "Researcher");
    input.set("avatar", "R");
    input.set("description", "Finds reliable sources");
    input.set("systemPrompt", "Research the assigned question.");
    input.set("model", "gpt-5.4-mini");
    input.set("temperature", "0.2");
    input.set("maxOutputTokens", "2000");
    input.set("memoryBudgetPercent", "15");
    input.set("allowedScopes", "agent,team");
    input.set("skillLinks", "[]");

    expect(await mutations.create(input)).toEqual({
      ok: true,
      fieldErrors: {},
      formError: null,
    });
    expect(repository.records.get(AGENT_ID)?.ownerId).toBe(OWNER_ID);
  });

  it("returns field-scoped validation errors without writing", async () => {
    const repository = new InMemoryAgentRepository([]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => AGENT_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });

    const result = await mutations.create(new FormData());

    expect(result.ok).toBe(false);
    expect(result.fieldErrors.name?.[0]).toBeTruthy();
    expect(result.fieldErrors.systemPrompt?.[0]).toBeTruthy();
    expect(repository.records).toHaveLength(0);
  });

  it("edits the owned definition without accepting identity fields", async () => {
    const repository = new InMemoryAgentRepository([agent()]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => COPY_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });
    const input = new FormData();
    input.set("id", AGENT_ID);
    input.set("ownerId", OTHER_OWNER_ID);
    input.set("name", "Senior Researcher");
    input.set("avatar", "R");
    input.set("description", "Finds reliable sources");
    input.set("systemPrompt", "Research and cite the assigned question.");
    input.set("model", "gpt-5.4-mini");
    input.set("temperature", "0.2");
    input.set("maxOutputTokens", "2000");
    input.set("memoryBudgetPercent", "15");
    input.set("allowedScopes", "agent,team");
    input.set("skillLinks", "[]");

    expect(await mutations.update(input)).toMatchObject({ ok: true });
    expect(repository.records.get(AGENT_ID)).toMatchObject({
      id: AGENT_ID,
      ownerId: OWNER_ID,
      name: "Senior Researcher",
    });
  });

  it("duplicates into a new owner-scoped active definition", async () => {
    const repository = new InMemoryAgentRepository([agent()]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => COPY_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });

    const result = await mutations.duplicate(AGENT_ID);
    const active = await repository.list(OWNER_ID, false);

    expect(result).toEqual({ ok: true, fieldErrors: {}, formError: null });
    expect(active.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: AGENT_ID, name: "Researcher" },
      { id: COPY_ID, name: "Researcher Copy" },
    ]);
  });

  it("archives an active definition and restore makes it visible again", async () => {
    const repository = new InMemoryAgentRepository([agent()]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => COPY_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });

    expect(await mutations.archive(AGENT_ID)).toMatchObject({ ok: true });
    expect(await repository.list(OWNER_ID, false)).toHaveLength(0);
    expect(await repository.list(OWNER_ID, true)).toHaveLength(1);

    expect(await mutations.restore(AGENT_ID)).toMatchObject({ ok: true });
    expect(await repository.list(OWNER_ID, false)).toHaveLength(1);
    expect(await repository.list(OWNER_ID, true)).toHaveLength(0);
  });

  it("cannot mutate a definition owned by another session", async () => {
    const repository = new InMemoryAgentRepository([agent(OTHER_OWNER_ID)]);
    const mutations = createAgentMutations({
      getOwnerId: async () => OWNER_ID,
      repository,
      createId: () => COPY_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });

    expect(await mutations.archive(AGENT_ID)).toEqual({
      ok: false,
      fieldErrors: {},
      formError: "Agent not found",
    });
    expect(repository.records.get(AGENT_ID)?.archivedAt).toBeNull();
  });
});
