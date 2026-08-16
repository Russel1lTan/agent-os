import { describe, expect, it } from "vitest";

import {
  createRunSnapshot,
  type Agent,
  type Skill,
  type Team,
} from "./index.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const AGENT_ID = "20000000-0000-4000-8000-000000000001";
const SECOND_AGENT_ID = "20000000-0000-4000-8000-000000000002";
const SKILL_ONE_ID = "40000000-0000-4000-8000-000000000001";
const SKILL_TWO_ID = "40000000-0000-4000-8000-000000000002";

describe("createRunSnapshot", () => {
  it("isolates and deeply freezes run configuration", () => {
    const agents: Agent[] = [
      {
        id: AGENT_ID,
        ownerId: OWNER_ID,
        name: "Researcher",
        avatar: null,
        description: "Finds relevant evidence",
        systemPrompt: "Research carefully.",
        model: {
          provider: "openai",
          model: "gpt-5",
          temperature: 0.2,
          maxOutputTokens: 2_000,
        },
        memoryPolicy: {
          allowedScopes: ["global", "agent", "team"],
          budgetPercent: 15,
        },
        skillLinks: [
          { skillId: SKILL_TWO_ID, position: 1 },
          { skillId: SKILL_ONE_ID, position: 0 },
        ],
        version: 1,
        archivedAt: null,
      },
      {
        id: SECOND_AGENT_ID,
        ownerId: OWNER_ID,
        name: "Reviewer",
        avatar: null,
        description: "Reviews evidence",
        systemPrompt: "Review carefully.",
        model: {
          provider: "openai",
          model: "gpt-5",
          temperature: 0.1,
          maxOutputTokens: 1_000,
        },
        memoryPolicy: {
          allowedScopes: ["global", "agent", "team"],
          budgetPercent: 15,
        },
        skillLinks: [],
        version: 1,
        archivedAt: null,
      },
    ];
    const skills: Skill[] = [
      {
        id: SKILL_ONE_ID,
        ownerId: OWNER_ID,
        name: "Source Review",
        description: "Review source quality",
        instructions: "Prefer primary sources.",
        tags: ["research"],
        version: 1,
        archivedAt: null,
      },
      {
        id: SKILL_TWO_ID,
        ownerId: OWNER_ID,
        name: "Synthesis",
        description: "Synthesize findings",
        instructions: "Resolve conflicting evidence.",
        tags: ["writing"],
        version: 1,
        archivedAt: null,
      },
    ];
    const team: Team = {
      id: "30000000-0000-4000-8000-000000000001",
      ownerId: OWNER_ID,
      name: "Research Team",
      description: "Researches a question",
      instructions: "Return a concise report.",
      coordinatorAgentId: AGENT_ID,
      memoryBudgetPercent: 15,
      members: [
        {
          agentId: AGENT_ID,
          responsibility: "Plan, research, and synthesize",
          position: 1,
          canReceiveDelegation: true,
        },
        {
          agentId: SECOND_AGENT_ID,
          responsibility: "Review the evidence",
          position: 0,
          canReceiveDelegation: true,
        },
      ],
      version: 1,
      archivedAt: null,
    };

    const snapshot = createRunSnapshot({ team, agents, skills });
    agents[0]!.name = "Renamed after run creation";
    agents[0]!.skillLinks.reverse();

    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.agents[0]!.name).toBe("Researcher");
    expect(snapshot.agents[0]!.skillLinks.map((link) => link.skillId)).toEqual([
      SKILL_ONE_ID,
      SKILL_TWO_ID,
    ]);
    expect(snapshot.team.members.map((member) => member.agentId)).toEqual([
      SECOND_AGENT_ID,
      AGENT_ID,
    ]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.agents[0]!.model)).toBe(true);
    expect(Object.isFrozen(snapshot.agents[0]!.skillLinks)).toBe(true);
  });
});
