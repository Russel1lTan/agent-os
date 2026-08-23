import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const realtime = vi.hoisted(() => ({
  createClient: vi.fn(),
  channel: vi.fn(),
  on: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  listeners: [] as Array<() => void>,
  subscribeCallback: undefined as ((status: string) => void) | undefined,
}));

vi.mock("../../lib/supabase/client", () => ({
  createClient: realtime.createClient,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import type { CollaborationMessage } from "./collaboration-chat";
import { RunActivity, type RunActivityPage } from "./run-activity";

const runId = "60000000-0000-4000-8000-000000000120";
const recoveredMessage: CollaborationMessage = {
  sequence: 2,
  messageKey: "recovered",
  stepId: null,
  sender: {
    kind: "coordinator",
    id: "11111111-1111-4111-8111-111111111111",
    name: "Mina",
    avatar: "M",
  },
  recipients: [],
  messageType: "planning",
  content: "Recovered content",
  summary: "Recovered summary",
  metadata: {},
  createdAt: "2026-08-24T00:01:00.000Z",
};

function page(overrides: Partial<RunActivityPage> = {}): RunActivityPage {
  return {
    events: [],
    messages: [],
    eventCursor: 0,
    messageCursor: 0,
    ...overrides,
  };
}

function response(body: RunActivityPage, ok = true) {
  return Promise.resolve({
    ok,
    json: async () => body,
  } as Response);
}

async function flushActivity() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderActivity() {
  return render(
    <RunActivity
      initialEvents={[]}
      initialMessages={[]}
      runId={runId}
      steps={[]}
    />,
  );
}

describe("RunActivity realtime resilience", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    realtime.listeners.length = 0;
    realtime.subscribeCallback = undefined;
    realtime.createClient.mockReset();
    realtime.channel.mockReset();
    realtime.on.mockReset();
    realtime.subscribe.mockReset();
    realtime.unsubscribe.mockReset().mockResolvedValue(undefined);

    const channel = {
      on: realtime.on,
      subscribe: realtime.subscribe,
      unsubscribe: realtime.unsubscribe,
    };
    realtime.on.mockImplementation(
      (_event: string, _filter: unknown, listener: () => void) => {
        realtime.listeners.push(listener);
        return channel;
      },
    );
    realtime.subscribe.mockImplementation(
      (callback: (status: string) => void) => {
        realtime.subscribeCallback = callback;
        return channel;
      },
    );
    realtime.channel.mockReturnValue(channel);
    realtime.createClient.mockReturnValue({ channel: realtime.channel });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses one channel with two listeners, coalesces overlapping inserts, and cleans up", async () => {
    let resolveInsert!: (value: Response) => void;
    const insertFetch = new Promise<Response>((resolve) => {
      resolveInsert = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => response(page()))
      .mockImplementationOnce(() => response(page()))
      .mockImplementationOnce(() => insertFetch)
      .mockImplementationOnce(() => response(page()));
    vi.stubGlobal("fetch", fetchMock);

    const view = renderActivity();
    await flushActivity();
    act(() => realtime.subscribeCallback?.("SUBSCRIBED"));
    await flushActivity();

    expect(realtime.channel).toHaveBeenCalledTimes(1);
    expect(realtime.listeners).toHaveLength(2);
    expect(
      realtime.on.mock.calls.map(
        (call) => (call[1] as { table: string }).table,
      ),
    ).toEqual(["run_events", "run_messages"]);

    act(() => {
      realtime.listeners[0]?.();
      realtime.listeners[1]?.();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    resolveInsert({ ok: true, json: async () => page() } as Response);
    await flushActivity();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);

    view.unmount();
    expect(realtime.unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps polling after subscribed catch-up fails and recovers without another insert", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => response(page()))
      .mockImplementationOnce(() => response(page(), false))
      .mockImplementationOnce(() =>
        response(page({ messages: [recoveredMessage], messageCursor: 2 })),
      );
    vi.stubGlobal("fetch", fetchMock);

    renderActivity();
    await flushActivity();
    act(() => realtime.subscribeCallback?.("SUBSCRIBED"));
    await flushActivity();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Recovered summary")).toBeInTheDocument();
  });
});

describe("RunActivity tabs", () => {
  beforeEach(() => {
    realtime.createClient.mockReturnValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => response(page())),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("implements roving tab focus and selection for arrow, Home, and End keys", async () => {
    const user = userEvent.setup();
    renderActivity();
    const collaboration = screen.getByRole("tab", { name: "Collaboration" });
    const timeline = screen.getByRole("tab", { name: "Timeline" });

    expect(collaboration).toHaveAttribute("tabindex", "0");
    expect(timeline).toHaveAttribute("tabindex", "-1");
    collaboration.focus();

    await user.keyboard("{ArrowRight}");
    expect(timeline).toHaveFocus();
    expect(timeline).toHaveAttribute("aria-selected", "true");
    expect(timeline).toHaveAttribute("tabindex", "0");

    await user.keyboard("{ArrowLeft}");
    expect(collaboration).toHaveFocus();
    await user.keyboard("{End}");
    expect(timeline).toHaveFocus();
    await user.keyboard("{Home}");
    expect(collaboration).toHaveFocus();
  });
});
