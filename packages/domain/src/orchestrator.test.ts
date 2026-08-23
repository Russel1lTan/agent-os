import { describe, expect, it } from "vitest";

import {
  AgentStepResultSchema,
  CoordinatorReviewSchema,
  MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH,
  MAX_COLLABORATION_MESSAGE_KEY_LENGTH,
  MAX_COORDINATOR_STEP_ID_LENGTH,
  MAX_COORDINATOR_STEP_TEXT_LENGTH,
  ModelConfigSchema,
  SynthesisResultSchema,
  collaborationStepKey,
  createRunSnapshot,
  formatCoordinatorPlanningContent,
  validateCoordinatorPlan,
  type Agent,
  type Team,
} from "./index.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const COORDINATOR_ID = "20000000-0000-4000-8000-000000000001";
const MEMBER_ID = "20000000-0000-4000-8000-000000000002";
const UNKNOWN_ID = "20000000-0000-4000-8000-000000000099";

function agent(id: string, name: string): Agent {
  return {
    id,
    ownerId: OWNER_ID,
    name,
    avatar: null,
    description: name,
    systemPrompt: `Act as ${name}.`,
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

const agents = [
  agent(COORDINATOR_ID, "Coordinator"),
  agent(MEMBER_ID, "Member"),
];
const team: Team = {
  id: "30000000-0000-4000-8000-000000000001",
  ownerId: OWNER_ID,
  name: "Team",
  description: "Test team",
  instructions: "Work sequentially.",
  coordinatorAgentId: COORDINATOR_ID,
  memoryBudgetPercent: 15,
  members: [
    {
      agentId: COORDINATOR_ID,
      responsibility: "Coordinate",
      position: 0,
      canReceiveDelegation: true,
    },
    {
      agentId: MEMBER_ID,
      responsibility: "Execute",
      position: 1,
      canReceiveDelegation: true,
    },
  ],
  version: 1,
  archivedAt: null,
};
const snapshot = createRunSnapshot({ team, agents, skills: [] });

function step(id: string, agentId = MEMBER_ID, dependsOn: string[] = []) {
  return {
    id,
    agentId,
    objective: `Complete ${id}`,
    completionCriteria: `Return ${id}`,
    dependsOn,
  };
}

describe("validateCoordinatorPlan", () => {
  it("rejects an assignee who is not an eligible team member", () => {
    expect(() =>
      validateCoordinatorPlan(
        { steps: [step("research", UNKNOWN_ID)] },
        snapshot,
      ),
    ).toThrow(`Plan assigns ineligible agent ${UNKNOWN_ID}`);
  });

  it("rejects duplicate step identifiers", () => {
    expect(() =>
      validateCoordinatorPlan(
        { steps: [step("research"), step("research")] },
        snapshot,
      ),
    ).toThrow("Plan contains duplicate step research");
  });

  it("rejects a dependency that is not an earlier step", () => {
    expect(() =>
      validateCoordinatorPlan(
        { steps: [step("review", MEMBER_ID, ["research"]), step("research")] },
        snapshot,
      ),
    ).toThrow("Step review depends on unavailable prior step research");
  });

  it("rejects plans with more than eight steps", () => {
    expect(() =>
      validateCoordinatorPlan(
        {
          steps: Array.from({ length: 9 }, (_, index) => step(`step-${index}`)),
        },
        snapshot,
      ),
    ).toThrow();
  });

  it("accepts the longest persisted step identifier and rejects the first overflowing identifier", () => {
    const boundaryId = "s".repeat(MAX_COORDINATOR_STEP_ID_LENGTH);
    const overflowId = `${boundaryId}s`;

    expect(collaborationStepKey(boundaryId, "legacy-result")).toHaveLength(
      MAX_COLLABORATION_MESSAGE_KEY_LENGTH,
    );
    expect(collaborationStepKey(overflowId, "legacy-result")).toHaveLength(
      MAX_COLLABORATION_MESSAGE_KEY_LENGTH + 1,
    );
    expect(
      validateCoordinatorPlan({ steps: [step(boundaryId)] }, snapshot).steps[0]
        ?.id,
    ).toBe(boundaryId);
    expect(() =>
      validateCoordinatorPlan({ steps: [step(overflowId)] }, snapshot),
    ).toThrow();
  });

  it("uses the persisted identifier bound for dependencies and caps their count", () => {
    const boundaryId = "d".repeat(MAX_COORDINATOR_STEP_ID_LENGTH);
    const priorSteps = [step(boundaryId)];

    expect(
      validateCoordinatorPlan(
        {
          steps: [...priorSteps, step("final", MEMBER_ID, [boundaryId])],
        },
        snapshot,
      ).steps[1]?.dependsOn,
    ).toEqual([boundaryId]);
    expect(() =>
      validateCoordinatorPlan(
        {
          steps: [...priorSteps, step("final", MEMBER_ID, [`${boundaryId}d`])],
        },
        snapshot,
      ),
    ).toThrow();

    const sevenPriorSteps = Array.from({ length: 7 }, (_, index) =>
      step(`prior-${index}`),
    );
    expect(
      validateCoordinatorPlan(
        {
          steps: [
            ...sevenPriorSteps,
            step(
              "final",
              MEMBER_ID,
              sevenPriorSteps.map(({ id }) => id),
            ),
          ],
        },
        snapshot,
      ).steps[7]?.dependsOn,
    ).toHaveLength(7);
    expect(() =>
      validateCoordinatorPlan(
        {
          steps: [
            ...sevenPriorSteps,
            step("final", MEMBER_ID, [
              ...sevenPriorSteps.map(({ id }) => id),
              sevenPriorSteps[0]!.id,
            ]),
          ],
        },
        snapshot,
      ),
    ).toThrow();
  });

  it("accepts an exactly message-sized planning transcript and rejects the next character", () => {
    const planSteps = Array.from({ length: 8 }, (_, index) => ({
      ...step(`step-${index}`),
      objective:
        index < 4 ? "o".repeat(10_000) : index === 4 ? "o".repeat(9_889) : "o",
      completionCriteria:
        index < 4 ? "c".repeat(10_000) : index === 4 ? "c".repeat(9_889) : "c",
    }));

    const boundaryPlan = validateCoordinatorPlan(
      { steps: planSteps },
      snapshot,
    );
    const overflowPlan = {
      steps: planSteps.map((planStep, index) =>
        index === 4
          ? { ...planStep, objective: `${planStep.objective}o` }
          : planStep,
      ),
    };

    expect(formatCoordinatorPlanningContent(boundaryPlan)).toHaveLength(
      MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH,
    );
    expect(formatCoordinatorPlanningContent(overflowPlan)).toHaveLength(
      MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH + 1,
    );
    expect(() => validateCoordinatorPlan(overflowPlan, snapshot)).toThrow();
  });
});

describe("collaboration result contracts", () => {
  it("requires a non-empty summary for agent step results", () => {
    expect(
      AgentStepResultSchema.parse({
        output: "Evidence",
        summary: "Evidence found",
      }),
    ).toEqual({ output: "Evidence", summary: "Evidence found" });
    expect(() => AgentStepResultSchema.parse({ output: "Evidence" })).toThrow();
  });

  it("accepts coordinator review decisions with feedback and summary", () => {
    expect(
      CoordinatorReviewSchema.parse({
        decision: "revise",
        feedback: "Add a primary source",
        summary: "Primary source missing",
      }),
    ).toMatchObject({ decision: "revise" });
  });

  it("accepts message-sized model output and rejects output that persistence cannot store", () => {
    const boundary = "x".repeat(100_000);

    expect(
      AgentStepResultSchema.parse({ output: boundary, summary: "Boundary" })
        .output,
    ).toHaveLength(100_000);
    expect(
      SynthesisResultSchema.parse({ output: boundary }).output,
    ).toHaveLength(100_000);
    expect(() =>
      AgentStepResultSchema.parse({
        output: `${boundary}x`,
        summary: "Too large",
      }),
    ).toThrow();
    expect(() =>
      SynthesisResultSchema.parse({ output: `${boundary}x` }),
    ).toThrow();
  });

  it("bounds configured model output to the collaboration persistence envelope", () => {
    const config = {
      provider: "openai",
      model: "gpt-5",
      temperature: 0.2,
      maxOutputTokens: 25_000,
    };

    expect(ModelConfigSchema.parse(config)).toEqual(config);
    expect(() =>
      ModelConfigSchema.parse({
        ...config,
        maxOutputTokens: 25_001,
      }),
    ).toThrow();
  });

  it("accepts exact objective and criteria bounds and rejects the next character", () => {
    const boundary = "x".repeat(MAX_COORDINATOR_STEP_TEXT_LENGTH);
    const boundaryStep = {
      ...step("research"),
      objective: boundary,
      completionCriteria: boundary,
    };

    expect(
      validateCoordinatorPlan({ steps: [boundaryStep] }, snapshot).steps[0],
    ).toEqual(boundaryStep);
    expect(() =>
      validateCoordinatorPlan(
        {
          steps: [{ ...boundaryStep, objective: `${boundary}x` }],
        },
        snapshot,
      ),
    ).toThrow();
    expect(() =>
      validateCoordinatorPlan(
        {
          steps: [{ ...boundaryStep, completionCriteria: `${boundary}x` }],
        },
        snapshot,
      ),
    ).toThrow();
  });
});
