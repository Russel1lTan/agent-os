import { describe, expect, it } from "vitest";

import {
  validateTeam,
  type Agent,
  type Team,
} from "./index.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const COORDINATOR_ID = "20000000-0000-4000-8000-000000000001";
const MEMBER_ID = "20000000-0000-4000-8000-000000000002";

function agent(id: string, name: string): Agent {
  return {
    id,
    ownerId: OWNER_ID,
    name,
    avatar: null,
    description: "A team member",
    systemPrompt: `Act as ${name}`,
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
    skillLinks: [],
    version: 1,
    archivedAt: null,
  };
}

function team(): Team {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    ownerId: OWNER_ID,
    name: "Research Team",
    description: "Researches and reviews a question",
    instructions: "Produce an evidence-based answer.",
    coordinatorAgentId: COORDINATOR_ID,
    memoryBudgetPercent: 15,
    members: [
      {
        agentId: COORDINATOR_ID,
        responsibility: "Plan and synthesize",
        position: 0,
        canReceiveDelegation: true,
      },
      {
        agentId: MEMBER_ID,
        responsibility: "Perform research",
        position: 1,
        canReceiveDelegation: true,
      },
    ],
    version: 1,
    archivedAt: null,
  };
}

describe("validateTeam", () => {
  it("rejects a coordinator who cannot receive delegation", () => {
    const input = team();
    input.members[0]!.canReceiveDelegation = false;

    expect(() =>
      validateTeam(input, [
        agent(COORDINATOR_ID, "Coordinator"),
        agent(MEMBER_ID, "Researcher"),
      ]),
    ).toThrow("Coordinator must be an eligible team member");
  });

  it("rejects a member owned by another user", () => {
    const foreignMember = agent(MEMBER_ID, "Researcher");
    foreignMember.ownerId = "10000000-0000-4000-8000-000000000002";

    expect(() =>
      validateTeam(team(), [
        agent(COORDINATOR_ID, "Coordinator"),
        foreignMember,
      ]),
    ).toThrow(`Agent ${MEMBER_ID} is not available to this owner`);
  });
});
