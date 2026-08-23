import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createAgentDefinitionRepository,
  createSkillDefinitionRepository,
} from "./definition-repositories";
import {
  completeDemoRun,
  controlRun,
  loadRunDetail,
  mapCollaborationMessages,
  submitTaskRun,
} from "./run-data";

const ownerId = "10000000-0000-4000-8000-000000000001";
const teamId = "44444444-4444-4444-8444-444444444444";

function enableDemo() {
  vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
  vi.stubEnv("NODE_ENV", "development");
}

describe("mapCollaborationMessages", () => {
  it("uses frozen identities for sender and recipients with safe unknown placeholders", () => {
    const messages = mapCollaborationMessages(
      [
        {
          sequence: 1,
          message_key: "delegation",
          step_id: null,
          sender_kind: "coordinator",
          sender_agent_id: "11111111-1111-4111-8111-111111111111",
          recipient_agent_ids: [
            "22222222-2222-4222-8222-222222222222",
            "99999999-9999-4999-8999-999999999999",
          ],
          message_type: "delegation",
          content: "Delegate safely",
          summary: "Delegation summary",
          metadata: {},
          created_at: "2026-08-24T00:00:00.000Z",
        },
        {
          sequence: 2,
          message_key: "unknown-result",
          step_id: null,
          sender_kind: "agent",
          sender_agent_id: "99999999-9999-4999-8999-999999999999",
          recipient_agent_ids: [],
          message_type: "result",
          content: "Unknown sender result",
          summary: "Unknown sender summary",
          metadata: {},
          created_at: "2026-08-24T00:01:00.000Z",
        },
      ],
      {
        agents: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "Frozen Coordinator",
            avatar: "FC",
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Frozen Researcher",
            avatar: null,
          },
        ],
      },
    );

    expect(messages[0]?.sender).toEqual({
      kind: "coordinator",
      id: "11111111-1111-4111-8111-111111111111",
      name: "Frozen Coordinator",
      avatar: "FC",
    });
    expect(
      messages[0]?.recipients.map(({ name, avatar }) => ({ name, avatar })),
    ).toEqual([
      { name: "Frozen Researcher", avatar: "FR" },
      { name: "Unknown agent", avatar: "?" },
    ]);
    expect(messages[1]?.sender).toMatchObject({
      kind: "agent",
      name: "Unknown agent",
      avatar: "?",
    });
  });
});

describe("demo collaboration schema compatibility", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires the authenticated owner for demo completion and controls", async () => {
    enableDemo();
    const runId = await submitTaskRun(ownerId, {
      teamId,
      goal: "Keep demo mutations owner isolated",
      inputTokenBudget: 20_000,
      memoryBudgetPercent: 15,
    });
    const otherOwner = "10000000-0000-4000-8000-000000000099";

    await expect(completeDemoRun(otherOwner, runId)).rejects.toThrow(
      "Run not found",
    );
    await expect(controlRun(otherOwner, runId, "cancel", 0)).rejects.toThrow(
      "Run not found",
    );
    await expect(completeDemoRun(ownerId, runId)).resolves.toBeUndefined();
    await expect(loadRunDetail(ownerId, runId)).resolves.toMatchObject({
      status: "completed",
    });
  });
  it("completes a normal demo with summaries and a coordinator review", async () => {
    enableDemo();
    const runId = await submitTaskRun(ownerId, {
      teamId,
      goal: "Produce a deterministic brief",
      inputTokenBudget: 20_000,
      memoryBudgetPercent: 15,
    });

    await expect(completeDemoRun(ownerId, runId)).resolves.toBeUndefined();
    const detail = await loadRunDetail(ownerId, runId);
    expect(detail?.status).toBe("completed");
    expect(
      detail?.messages.some(({ messageType }) => messageType === "review"),
    ).toBe(true);
    expect(
      detail?.messages
        .filter(({ messageType }) =>
          ["result", "revision", "review"].includes(messageType),
        )
        .every(({ summary }) => summary.trim().length > 0),
    ).toBe(true);
  });

  it("executes a demo team whose selected agent has a linked skill", async () => {
    enableDemo();
    const agents = await createAgentDefinitionRepository();
    const skills = await createSkillDefinitionRepository();
    const researchLead = await agents.findById(
      ownerId,
      "11111111-1111-4111-8111-111111111111",
    );
    const evidenceReview = await skills.findById(
      ownerId,
      "33333333-3333-4333-8333-333333333333",
    );
    if (!researchLead || !evidenceReview)
      throw new Error("Demo fixture missing");
    const linkedResearchLead = {
      ...researchLead,
      skillLinks: [{ skillId: evidenceReview.id, position: 0 }],
    };
    await agents.save(linkedResearchLead, researchLead.version);

    try {
      const runId = await submitTaskRun(ownerId, {
        teamId,
        goal: "Execute a skilled deterministic brief",
        inputTokenBudget: 20_000,
        memoryBudgetPercent: 15,
      });

      await expect(completeDemoRun(ownerId, runId)).resolves.toBeUndefined();
    } finally {
      await agents.save(researchLead, linkedResearchLead.version);
    }
  });
  it("records each demo completion once in the ordered Timeline", async () => {
    enableDemo();
    const runId = await submitTaskRun(ownerId, {
      teamId,
      goal: "Record deterministic completion events",
      inputTokenBudget: 20_000,
      memoryBudgetPercent: 15,
    });

    await completeDemoRun(ownerId, runId);
    await completeDemoRun(ownerId, runId);
    const detail = await loadRunDetail(ownerId, runId);

    expect(detail?.events.map(({ sequence }) => sequence)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(
      detail?.events.map(({ eventType, payload }) => ({ eventType, payload })),
    ).toEqual([
      { eventType: "task_queued", payload: {} },
      { eventType: "planning_started", payload: {} },
      { eventType: "plan_ready", payload: {} },
      { eventType: "run_started", payload: {} },
      {
        eventType: "step_completed",
        payload: { stepId: `${runId}-research` },
      },
      {
        eventType: "step_completed",
        payload: { stepId: `${runId}-editorial` },
      },
      { eventType: "synthesis_started", payload: {} },
      { eventType: "run_completed", payload: { status: "completed" } },
    ]);
  });
  it("recovers with a durable outline summary and reviews every remaining step", async () => {
    enableDemo();
    const runId = await submitTaskRun(ownerId, {
      teamId,
      goal: "Recover a deterministic brief",
      inputTokenBudget: 20_000,
      memoryBudgetPercent: 15,
    });

    await expect(
      completeDemoRun(ownerId, runId, "recovery"),
    ).resolves.toBeUndefined();
    const detail = await loadRunDetail(ownerId, runId);
    expect(detail?.status).toBe("completed");
    expect(
      detail?.messages.filter(({ messageType }) => messageType === "review"),
    ).toHaveLength(2);
    expect(
      detail?.messages.find(
        ({ messageKey }) => messageKey === "step:outline:result:0",
      )?.summary,
    ).toBe("Durable outline summary");
  });
});
