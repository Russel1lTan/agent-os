import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SaveMemoryDialog } from "./save-memory-dialog";

const RUN_ID = "60000000-0000-4000-8000-000000000001";
const TEAM_ID = "30000000-0000-4000-8000-000000000001";

describe("SaveMemoryDialog", () => {
  it("requires a reviewed summary, scope, tags, and importance before explicitly saving provenance", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ ok: true });
    render(
      <SaveMemoryDialog
        initialSummary="Completed output to review"
        onSave={onSave}
        scopeOptions={[
          { type: "global", label: "Global" },
          { type: "team", id: TEAM_ID, label: "Research Team" },
        ]}
        sourceRunId={RUN_ID}
      />,
    );

    await user.clear(screen.getByRole("textbox", { name: "Summary" }));
    await user.type(
      screen.getByRole("textbox", { name: "Summary" }),
      "Reviewed evidence checklist",
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Scope" }),
      `team:${TEAM_ID}`,
    );
    await user.type(
      screen.getByRole("textbox", { name: "Tags" }),
      "evidence, review",
    );
    await user.clear(screen.getByRole("spinbutton", { name: "Importance" }));
    await user.type(
      screen.getByRole("spinbutton", { name: "Importance" }),
      "0.8",
    );
    await user.click(screen.getByRole("button", { name: "Save memory" }));

    expect(onSave).toHaveBeenCalledWith({
      summary: "Reviewed evidence checklist",
      scope: { type: "team", id: TEAM_ID },
      tags: ["evidence", "review"],
      importance: 0.8,
      sourceRunId: RUN_ID,
    });
    expect(screen.getByText(`Source run: ${RUN_ID}`)).toBeVisible();
  });

  it("never saves automatically when a completed output is merely displayed", () => {
    const onSave = vi.fn();
    render(
      <SaveMemoryDialog
        initialSummary="Completed output to review"
        onSave={onSave}
        scopeOptions={[{ type: "global", label: "Global" }]}
        sourceRunId={RUN_ID}
      />,
    );

    expect(onSave).not.toHaveBeenCalled();
  });
});
