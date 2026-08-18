"use client";

import Link from "next/link";
import { useActionState } from "react";

import { EMPTY_ACTION_STATE, type DefinitionActionState } from "./action-state";

type DefinitionItem = {
  id: string;
  name: string;
  description: string;
  avatar?: string | null;
};

type DefinitionListProps = {
  items: DefinitionItem[];
  basePath: string;
  archived: boolean;
  duplicateAction: (
    state: DefinitionActionState,
    formData: FormData,
  ) => Promise<DefinitionActionState>;
  statusAction: (
    state: DefinitionActionState,
    formData: FormData,
  ) => Promise<DefinitionActionState>;
};

function RowAction({
  action,
  id,
  label,
}: {
  action: DefinitionListProps["statusAction"];
  id: string;
  label: string;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    EMPTY_ACTION_STATE,
  );
  return (
    <form action={formAction}>
      <input name="id" type="hidden" value={id} />
      <button disabled={pending} type="submit">
        {pending ? "Working…" : label}
      </button>
      {state.formError ? (
        <span className="row-action-error" role="status">
          {state.formError}
        </span>
      ) : null}
    </form>
  );
}

export function DefinitionList({
  items,
  basePath,
  archived,
  duplicateAction,
  statusAction,
}: DefinitionListProps) {
  if (items.length === 0) {
    return (
      <div className="empty-state">
        {archived
          ? "Nothing is archived. Definitions remain recoverable when you archive them."
          : "No definitions yet. Use the builder to create the first one."}
      </div>
    );
  }

  return (
    <div className="definition-list">
      {items.map((item) => (
        <article className="definition-row" key={item.id}>
          <span className="definition-avatar">
            {item.avatar?.trim() || item.name.slice(0, 2).toUpperCase()}
          </span>
          <div className="definition-copy">
            <strong>{item.name}</strong>
            <span>{item.description || "No description"}</span>
          </div>
          <div className="row-actions">
            {!archived ? (
              <Link href={`${basePath}?edit=${item.id}`}>Edit</Link>
            ) : null}
            {!archived ? (
              <RowAction action={duplicateAction} id={item.id} label="Copy" />
            ) : null}
            <RowAction
              action={statusAction}
              id={item.id}
              label={archived ? "Restore" : "Archive"}
            />
          </div>
        </article>
      ))}
    </div>
  );
}
