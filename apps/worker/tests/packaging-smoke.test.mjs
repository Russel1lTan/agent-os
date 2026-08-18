import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workerDirectory = fileURLToPath(new URL("..", import.meta.url));

test("the compiled worker loads compiled workspace packages without credentials", () => {
  const environment = { ...process.env };
  delete environment.AGENT_OS_DATABASE_URL;
  delete environment.OPENAI_API_KEY;

  const result = spawnSync(process.execPath, ["dist/main.js", "--smoke"], {
    cwd: workerDirectory,
    encoding: "utf8",
    env: environment,
    timeout: 10_000,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    status: "ok",
    runtime: "openai-responses",
    queue: "supabase-postgres",
    liveModelCall: false,
  });
});
