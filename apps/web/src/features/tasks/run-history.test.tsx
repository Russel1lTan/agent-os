import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));

vi.mock("../../lib/supabase/server", () => ({ createClient }));

import {
  loadRunHistory,
  loadRunHistoryFacets,
  mapRunHistoryFacets,
  mapRunHistory,
  parseRunHistoryFilters,
} from "../../lib/run-data";
import { RunHistory } from "./run-history";

const OWNER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TEAM_ID = "44444444-4444-4444-8444-444444444444";

function historyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "completed",
    created_at: "2026-08-17T09:00:00.000Z",
    updated_at: "2026-08-17T09:05:00.000Z",
    config_snapshot: { team: { id: TEAM_ID, name: "Frozen research team" } },
    tasks: { goal: "Prepare the launch brief" },
    usage_records: [
      { input_tokens: 120, cached_input_tokens: 30, output_tokens: 40 },
      { input_tokens: 80, cached_input_tokens: 10, output_tokens: 60 },
    ],
    ...overrides,
  };
}

describe("run history", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "0");
    createClient.mockReset();
  });

  it("orders immutable history newest first and aggregates tokens from the frozen run snapshot", () => {
    const history = mapRunHistory([
      historyRow({
        id: "22222222-2222-4222-8222-222222222222",
        created_at: "2026-08-17T08:00:00.000Z",
      }),
      historyRow(),
    ]);

    expect(history).toEqual([
      expect.objectContaining({
        id: "11111111-1111-4111-8111-111111111111",
        team: { id: TEAM_ID, name: "Frozen research team" },
        goal: "Prepare the launch brief",
        inputTokens: 200,
        cachedInputTokens: 40,
        outputTokens: 100,
        totalTokens: 300,
      }),
      expect.objectContaining({ id: "22222222-2222-4222-8222-222222222222" }),
    ]);
    expect(Object.isFrozen(history)).toBe(true);
    expect(Object.isFrozen(history[0])).toBe(true);
  });

  it("queries only the owner’s newest 50 runs and applies status and frozen-team filters", async () => {
    const limit = vi
      .fn()
      .mockResolvedValue({ data: [historyRow()], error: null });
    const query = { limit, order: vi.fn(), contains: vi.fn(), eq: vi.fn() };
    query.order.mockReturnValue(query);
    query.contains.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    const select = vi.fn(() => query);
    createClient.mockResolvedValue({ from: vi.fn(() => ({ select })) });

    await expect(
      loadRunHistory(OWNER_ID, { status: "completed", teamId: TEAM_ID }),
    ).resolves.toHaveLength(1);

    expect(select).toHaveBeenCalledWith(
      "id, status, created_at, updated_at, config_snapshot, tasks!inner(goal), usage_records(input_tokens, cached_input_tokens, output_tokens)",
    );
    expect(query.eq).toHaveBeenNthCalledWith(1, "owner_id", OWNER_ID);
    expect(query.eq).toHaveBeenNthCalledWith(2, "status", "completed");
    expect(query.contains).toHaveBeenCalledWith("config_snapshot", {
      team: { id: TEAM_ID },
    });
    expect(query.order).toHaveBeenCalledWith("created_at", {
      ascending: false,
    });
    expect(limit).toHaveBeenCalledWith(50);
  });

  it("loads facets from owner-scoped data without applying active result filters", async () => {
    const order = vi.fn().mockResolvedValue({
      data: [
        historyRow(),
        historyRow({
          status: "queued",
          config_snapshot: {
            team: {
              id: "55555555-5555-4555-8555-555555555555",
              name: "Editorial team",
            },
          },
        }),
      ],
      error: null,
    });
    const query = { order, eq: vi.fn() };
    query.eq.mockReturnValue(query);
    const select = vi.fn(() => query);
    createClient.mockResolvedValue({ from: vi.fn(() => ({ select })) });

    await expect(loadRunHistoryFacets(OWNER_ID)).resolves.toMatchObject({
      statuses: ["completed", "queued"],
      teams: [
        { id: "55555555-5555-4555-8555-555555555555", name: "Editorial team" },
        { id: TEAM_ID, name: "Frozen research team" },
      ],
    });
    expect(select).toHaveBeenCalledWith("status, config_snapshot");
    expect(query.eq).toHaveBeenCalledTimes(1);
    expect(query.eq).toHaveBeenCalledWith("owner_id", OWNER_ID);
  });
  it("ignores malformed history filters before they can affect a query", () => {
    expect(
      parseRunHistoryFilters({
        status: "not-a-run-status",
        team: "not-a-uuid",
      }),
    ).toEqual({});
  });
  it("renders filters, task navigation, and a stable run link", () => {
    const items = mapRunHistory([historyRow()]);

    render(
      <RunHistory
        facets={mapRunHistoryFacets([historyRow()])}
        filters={{ status: "completed", teamId: TEAM_ID }}
        items={items}
      />,
    );

    expect(screen.getByRole("link", { name: "New task" })).toHaveAttribute(
      "href",
      "/tasks/new",
    );
    expect(screen.getByRole("link", { name: "View run" })).toHaveAttribute(
      "href",
      "/runs/11111111-1111-4111-8111-111111111111",
    );
    expect(screen.getByRole("link", { name: "Completed" })).toHaveAttribute(
      "href",
      `/tasks?team=${TEAM_ID}`,
    );
    expect(
      screen.getByRole("link", { name: "Frozen research team" }),
    ).toHaveAttribute("href", "/tasks?status=completed");
    expect(
      screen.getByText("200 input · 40 cached · 100 output"),
    ).toBeInTheDocument();
  });

  it("keeps owner-scoped facets when filters return no rows and preserves the other active facet", () => {
    const facets = mapRunHistoryFacets([
      historyRow(),
      historyRow({
        id: "22222222-2222-4222-8222-222222222222",
        status: "queued",
        config_snapshot: {
          team: {
            id: "55555555-5555-4555-8555-555555555555",
            name: "Editorial team",
          },
        },
      }),
    ]);

    render(
      <RunHistory
        facets={facets}
        filters={{ status: "completed", teamId: TEAM_ID }}
        items={[]}
      />,
    );

    expect(screen.getByRole("link", { name: "All" })).toHaveAttribute(
      "href",
      "/tasks",
    );
    expect(screen.getByRole("link", { name: "Completed" })).toHaveAttribute(
      "href",
      `/tasks?team=${TEAM_ID}`,
    );
    expect(screen.getByRole("link", { name: "Queued" })).toHaveAttribute(
      "href",
      `/tasks?status=queued&team=${TEAM_ID}`,
    );
    expect(
      screen.getByRole("link", { name: "Frozen research team" }),
    ).toHaveAttribute("href", "/tasks?status=completed");
    expect(
      screen.getByRole("link", { name: "Editorial team" }),
    ).toHaveAttribute(
      "href",
      "/tasks?status=completed&team=55555555-5555-4555-8555-555555555555",
    );
  });
  it("explains how to create the first task when no history exists", () => {
    render(
      <RunHistory
        facets={{ statuses: [], teams: [] }}
        filters={{}}
        items={[]}
      />,
    );

    expect(
      screen.getByText("No tasks yet. Create a task to start a durable run."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New task" })).toHaveAttribute(
      "href",
      "/tasks/new",
    );
  });
});
