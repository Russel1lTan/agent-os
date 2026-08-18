import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClient } = vi.hoisted(() => ({
  createClient: vi.fn(async () => ({})),
}));
vi.mock("./supabase/server", () => ({ createClient }));

import { createTeamDefinitionRepository } from "./definition-repositories";

describe("demo definition repositories", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
    vi.stubEnv("NODE_ENV", "test");
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("provides the demo team within a valid E2E owner namespace", async () => {
    const repository = await createTeamDefinitionRepository();

    await expect(
      repository.list("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", false),
    ).resolves.toMatchObject([
      {
        id: "44444444-4444-4444-8444-444444444444",
        ownerId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      },
    ]);
  });

  it("selects the Supabase repository when the demo flag reaches production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    await createTeamDefinitionRepository();

    expect(createClient).toHaveBeenCalledOnce();
  });
});
