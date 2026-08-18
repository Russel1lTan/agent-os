"use client";

import { useState, type FormEvent } from "react";

export type MemoryScopeOption =
  | { type: "global"; label: string }
  | { type: "agent" | "team"; id: string; label: string };

export type SaveMemoryInput = {
  summary: string;
  scope: { type: "global" } | { type: "agent" | "team"; id: string };
  tags: string[];
  importance: number;
  sourceRunId: string;
};

export type SaveMemoryResult = { ok: true } | { ok: false; message: string };

export function SaveMemoryDialog({
  initialSummary,
  onSave,
  scopeOptions,
  sourceRunId,
}: {
  initialSummary: string;
  onSave: (input: SaveMemoryInput) => Promise<SaveMemoryResult>;
  scopeOptions: MemoryScopeOption[];
  sourceRunId: string;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const scopeValue = String(form.get("scope") ?? "global");
    const [type, id] = scopeValue.split(":", 2) as [
      "global" | "agent" | "team",
      string | undefined,
    ];
    const tags = String(form.get("tags") ?? "")
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
    if (
      !form.get("summary") ||
      tags.length === 0 ||
      !["global", "agent", "team"].includes(type) ||
      (type !== "global" && !id)
    ) {
      setMessage(
        "Review the summary, scope, tags, and importance before saving.",
      );
      return;
    }

    setSaving(true);
    const result = await onSave({
      summary: String(form.get("summary")).trim(),
      scope: type === "global" ? { type } : { type, id: id! },
      tags,
      importance: Number(form.get("importance")),
      sourceRunId,
    });
    setSaving(false);
    setMessage(result.ok ? "Memory saved." : result.message);
  }

  return (
    <section aria-label="Save memory" className="save-memory">
      <div className="section-heading">
        <h2>Save to memory</h2>
        <span className="count">Explicit review required</span>
      </div>
      <p className="field-hint">
        This completed output is not saved unless you review and confirm it.
      </p>
      <p className="field-hint">Source run: {sourceRunId}</p>
      <form className="builder-form" onSubmit={submit}>
        <div className="field-group">
          <label htmlFor="memory-summary">Summary</label>
          <textarea
            defaultValue={initialSummary}
            id="memory-summary"
            name="summary"
            required
            rows={4}
          />
        </div>
        <div className="field-group">
          <label htmlFor="memory-scope">Scope</label>
          <select defaultValue="global" id="memory-scope" name="scope">
            {scopeOptions.map((scope) => (
              <option
                key={
                  scope.type === "global"
                    ? scope.type
                    : `${scope.type}:${scope.id}`
                }
                value={
                  scope.type === "global"
                    ? "global"
                    : `${scope.type}:${scope.id}`
                }
              >
                {scope.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field-group">
          <label htmlFor="memory-tags">Tags</label>
          <input
            id="memory-tags"
            name="tags"
            placeholder="evidence, review"
            required
          />
        </div>
        <div className="field-group budget-field">
          <label htmlFor="memory-importance">Importance</label>
          <div>
            <input
              defaultValue="0.5"
              id="memory-importance"
              max="1"
              min="0"
              name="importance"
              required
              step="0.1"
              type="number"
            />
            <span>0–1</span>
          </div>
        </div>
        {message ? (
          <p
            className={
              message === "Memory saved." ? "field-hint" : "form-error"
            }
            role="status"
          >
            {message}
          </p>
        ) : null}
        <button className="primary-button" disabled={saving} type="submit">
          {saving ? "Saving…" : "Save memory"}
        </button>
      </form>
    </section>
  );
}
