import {
  AgentSchema,
  type Agent,
  type Skill,
  type Team,
} from "@agent-os/domain";
import { describe, expect, it } from "vitest";

import type {
  AgentDefinitionRepository,
  SkillDefinitionRepository,
  TeamDefinitionRepository,
} from "@/lib/definition-repositories";
import { createSkillMutations } from "../skills/actions-core";
import { createTeamMutations } from "../teams/actions-core";

const OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_ONE = "11111111-1111-4111-8111-111111111111";
const AGENT_TWO = "22222222-2222-4222-8222-222222222222";
const RECORD_ID = "33333333-3333-4333-8333-333333333333";

class MemoryRepository<
  T extends { id: string; ownerId: string; archivedAt: string | null },
> {
  records = new Map<string, T>();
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
  async save(record: T) {
    this.records.set(record.id, structuredClone(record));
    return structuredClone(record);
  }
}

function availableAgent(id: string, name: string): Agent {
  return AgentSchema.parse({
    id,
    ownerId: OWNER_ID,
    name,
    avatar: null,
    description: "",
    systemPrompt: "Do the assigned work.",
    model: {
      provider: "openai",
      model: "gpt-5.4-mini",
      temperature: 0.2,
      maxOutputTokens: 1000,
    },
    memoryPolicy: { allowedScopes: ["team"], budgetPercent: 15 },
    skillLinks: [],
    archivedAt: null,
  });
}

describe("skill and team mutations", () => {
  it("normalizes skill tags while deriving owner identity", async () => {
    const repository = new MemoryRepository<Skill>();
    const mutations = createSkillMutations({
      getOwnerId: async () => OWNER_ID,
      repository: repository as SkillDefinitionRepository,
      createId: () => RECORD_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });
    const input = new FormData();
    input.set("name", "Evidence review");
    input.set("description", "Check sources");
    input.set("instructions", "Prefer primary sources.");
    input.set("tags", " research, Quality, research ");

    expect(await mutations.create(input)).toMatchObject({ ok: true });
    expect(repository.records.get(RECORD_ID)).toMatchObject({
      ownerId: OWNER_ID,
      tags: ["research", "quality"],
    });
  });

  it("preserves submitted team order and rejects an ineligible coordinator", async () => {
    const teamRepository = new MemoryRepository<Team>();
    const agentRepository = new MemoryRepository<Agent>();
    await agentRepository.save(availableAgent(AGENT_ONE, "Planner"));
    await agentRepository.save(availableAgent(AGENT_TWO, "Writer"));
    const mutations = createTeamMutations({
      getOwnerId: async () => OWNER_ID,
      repository: teamRepository as TeamDefinitionRepository,
      agentRepository: agentRepository as AgentDefinitionRepository,
      createId: () => RECORD_ID,
      now: () => "2026-08-17T02:00:00.000Z",
    });
    const input = new FormData();
    input.set("name", "Briefing desk");
    input.set("description", "");
    input.set("instructions", "Work in sequence.");
    input.set("memoryBudgetPercent", "15");
    input.set("coordinatorAgentId", AGENT_TWO);
    input.set(
      "members",
      JSON.stringify([
        {
          agentId: AGENT_TWO,
          responsibility: "Write",
          position: 0,
          canReceiveDelegation: false,
        },
        {
          agentId: AGENT_ONE,
          responsibility: "Plan",
          position: 1,
          canReceiveDelegation: true,
        },
      ]),
    );

    const rejected = await mutations.create(input);
    expect(rejected.fieldErrors.coordinatorAgentId).toEqual([
      "Coordinator must be an eligible team member",
    ]);

    input.set("coordinatorAgentId", AGENT_ONE);
    expect(await mutations.create(input)).toMatchObject({ ok: true });
    expect(
      teamRepository.records
        .get(RECORD_ID)
        ?.members.map((member) => member.agentId),
    ).toEqual([AGENT_TWO, AGENT_ONE]);
  });
});
