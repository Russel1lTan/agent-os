import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTeamDefinitionRepository } from "./definition-repositories";

describe("demo definition repositories", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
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
});
