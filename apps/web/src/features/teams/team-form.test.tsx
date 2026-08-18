import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { TeamForm } from "./team-form";

const AGENTS = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Planner" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Researcher" },
  { id: "33333333-3333-4333-8333-333333333333", name: "Writer" },
];

describe("TeamForm", () => {
  it("offers only selected delegation-eligible members as coordinators", async () => {
    const user = userEvent.setup();
    render(<TeamForm agents={AGENTS} />);

    await user.click(screen.getByRole("checkbox", { name: "Add Planner" }));
    await user.click(screen.getByRole("checkbox", { name: "Add Researcher" }));
    await user.click(
      screen.getByRole("checkbox", {
        name: "Researcher can receive delegation",
      }),
    );

    const coordinator = screen.getByRole("combobox", { name: "Coordinator" });
    const options = within(coordinator).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Choose a coordinator",
      "Researcher",
    ]);
  });

  it("keeps validation feedback beside the coordinator field", () => {
    render(
      <TeamForm
        agents={AGENTS}
        state={{
          ok: false,
          fieldErrors: {
            coordinatorAgentId: ["Choose an eligible coordinator"],
          },
          formError: null,
        }}
      />,
    );

    const coordinator = screen.getByRole("combobox", { name: "Coordinator" });
    const error = screen.getByText("Choose an eligible coordinator");
    expect(coordinator).toHaveAccessibleDescription(error.textContent ?? "");
    expect(error.parentElement).toContainElement(coordinator);
  });

  it("submits members in their visible order", async () => {
    const user = userEvent.setup();
    let submittedMembers = "";
    render(
      <TeamForm
        agents={AGENTS}
        onSubmit={(formData) => {
          submittedMembers = String(formData.get("members"));
        }}
      />,
    );

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Editorial");
    await user.type(
      screen.getByRole("textbox", { name: "Team instructions" }),
      "Produce a concise brief",
    );
    await user.click(screen.getByRole("checkbox", { name: "Add Planner" }));
    await user.click(screen.getByRole("checkbox", { name: "Add Researcher" }));
    await user.click(
      screen.getByRole("button", { name: "Move Researcher up" }),
    );
    await user.click(screen.getByRole("button", { name: "Save team" }));

    expect(JSON.parse(submittedMembers)).toMatchObject([
      { agentId: AGENTS[1]!.id, position: 0 },
      { agentId: AGENTS[0]!.id, position: 1 },
    ]);
  });
});
