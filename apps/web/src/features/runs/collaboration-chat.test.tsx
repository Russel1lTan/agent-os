import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  CollaborationChat,
  type CollaborationMessage,
} from "./collaboration-chat";
import { mergeRunActivity, RunActivity } from "./run-activity";

const coordinator = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Mina",
  avatar: "M",
};
const researcher = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Researcher",
  avatar: "R",
};
const editor = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Editor",
  avatar: "E",
};

const messageTypes: CollaborationMessage["messageType"][] = [
  "planning",
  "delegation",
  "result",
  "review",
  "revision",
  "handoff",
  "synthesis",
  "final",
];

const messages: CollaborationMessage[] = messageTypes.map(
  (messageType, index) => ({
    sequence: index + 1,
    messageKey: `message-${index + 1}`,
    stepId: index > 0 && index < 6 ? "step-1" : null,
    sender:
      messageType === "result" || messageType === "revision"
        ? { kind: "agent", ...researcher }
        : { kind: "coordinator", ...coordinator },
    recipients:
      messageType === "delegation"
        ? [researcher]
        : messageType === "handoff"
          ? [editor]
          : [],
    messageType,
    content: `Full ${messageType} content`,
    summary: `${messageType} summary`,
    metadata: {},
    createdAt: `2026-08-24T00:0${index}:00.000Z`,
  }),
);

describe("CollaborationChat", () => {
  it("renders every collaboration message with frozen identities and audit detail", async () => {
    const user = userEvent.setup();
    render(<CollaborationChat messages={[...messages].reverse()} />);

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(8);
    expect(items.map((item) => item.getAttribute("data-message-type"))).toEqual(
      messageTypes,
    );
    expect(items[0]).toHaveTextContent("Mina");
    expect(items[0]).toHaveTextContent("Coordinator");
    expect(items[0]).toHaveTextContent("M");
    expect(items[1]).toHaveTextContent("To Researcher");
    expect(items[2]).toHaveTextContent("Researcher");
    expect(items[2]).toHaveTextContent("Agent");
    expect(items[5]).toHaveTextContent("To Editor");
    expect(items[7]).toHaveTextContent("final summary");
    expect(items[0]).toHaveTextContent("00:00 UTC");

    const firstSummary = screen.getAllByText("Full message")[0];
    expect(firstSummary).toBeDefined();
    const firstDetail = firstSummary?.closest("details");
    expect(firstDetail).not.toBeNull();
    expect(firstDetail).not.toHaveAttribute("open");
    await user.click(firstSummary!);
    expect(firstDetail).toHaveAttribute("open");
    expect(items[0]).toHaveTextContent("Full planning content");
  });

  it("shows collaboration by default and keeps the operational timeline available", async () => {
    const user = userEvent.setup();
    render(
      <RunActivity
        initialEvents={[
          {
            sequence: 1,
            eventType: "task_queued",
            createdAt: "2026-08-24T00:00:00.000Z",
            payload: {},
          },
        ]}
        initialMessages={messages.slice(0, 1)}
        runId="60000000-0000-4000-8000-000000000120"
        steps={[]}
      />,
    );

    expect(screen.getByRole("tab", { name: "Collaboration" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByRole("region", { name: "Agent collaboration" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Run timeline" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(screen.getByRole("tab", { name: "Timeline" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("region", { name: "Run timeline" })).toBeVisible();
  });
});

it("keeps independent activity cursors and deduplicates overlapping pages", () => {
  const planningMessage: CollaborationMessage = {
    sequence: 7,
    messageKey: "plan",
    stepId: null,
    sender: { kind: "coordinator", ...coordinator },
    recipients: [],
    messageType: "planning",
    content: "Plan",
    summary: "Plan summary",
    metadata: {},
    createdAt: "2026-08-17T00:00:10.000Z",
  };
  const delegationMessage: CollaborationMessage = {
    sequence: 9,
    messageKey: "delegation",
    stepId: "step-1",
    sender: { kind: "coordinator", ...coordinator },
    recipients: [editor],
    messageType: "delegation",
    content: "Draft",
    summary: "Draft the answer",
    metadata: {},
    createdAt: "2026-08-17T00:00:20.000Z",
  };
  const firstEvent = {
    sequence: 1,
    eventType: "task_queued",
    createdAt: "2026-08-17T00:00:00.000Z",
    payload: {},
  };
  const secondEvent = {
    sequence: 2,
    eventType: "step_completed",
    createdAt: "2026-08-17T00:01:00.000Z",
    payload: {},
  };

  const merged = mergeRunActivity(
    {
      events: [firstEvent],
      messages: [planningMessage],
      eventCursor: 1,
      messageCursor: 7,
    },
    {
      events: [firstEvent, secondEvent],
      messages: [planningMessage, delegationMessage],
      eventCursor: 2,
      messageCursor: 9,
    },
  );

  expect(merged.events.map((event) => event.sequence)).toEqual([1, 2]);
  expect(merged.messages.map((message) => message.sequence)).toEqual([7, 9]);
  expect(merged.eventCursor).toBe(2);
  expect(merged.messageCursor).toBe(9);
});
