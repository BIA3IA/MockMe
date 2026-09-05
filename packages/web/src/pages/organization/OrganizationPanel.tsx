/**
 * UI minimale di gestione Group e Tag (Milestone 4): lista + crea + rinomina
 * + elimina per entrambe le entità, in un'unica sezione semplice (nessun
 * design dedicato richiesto per l'MVP, vedi docs/roadmap.md).
 */
import { useState, type FormEvent } from "react";

import { useGroups } from "./use-groups.js";
import { useTags } from "./use-tags.js";

interface NamedEntity {
  id: string;
  name: string;
}

interface EntityListProps {
  title: string;
  items: NamedEntity[];
  loading: boolean;
  error: string | null;
  onCreate: (name: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  onRename: (id: string, name: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  onDelete: (id: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

function EntityList({
  title,
  items,
  loading,
  error,
  onCreate,
  onRename,
  onDelete,
}: EntityListProps): JSX.Element {
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError(null);
    if (newName.trim() === "") return;
    const result = await onCreate(newName.trim());
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setNewName("");
  }

  function startRename(item: NamedEntity): void {
    setRenamingId(item.id);
    setRenameValue(item.name);
    setFormError(null);
  }

  async function handleRename(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!renamingId || renameValue.trim() === "") return;
    const result = await onRename(renamingId, renameValue.trim());
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setRenamingId(null);
  }

  async function handleDelete(id: string): Promise<void> {
    setFormError(null);
    const result = await onDelete(id);
    if (!result.ok) {
      setFormError(result.message);
    }
  }

  return (
    <div>
      <h3>{title}</h3>
      {loading && <p>Caricamento…</p>}
      {error && <p role="alert">{error}</p>}
      {formError && <p role="alert">{formError}</p>}
      {!loading && items.length === 0 && <p>Nessuno ancora creato.</p>}
      {!loading && items.length > 0 && (
        <ul>
          {items.map((item) =>
            renamingId === item.id ? (
              <li key={item.id}>
                <form onSubmit={(event) => void handleRename(event)}>
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    aria-label={`Rinomina ${title}`}
                  />
                  <button type="submit">Salva</button>
                  <button type="button" onClick={() => setRenamingId(null)}>
                    Annulla
                  </button>
                </form>
              </li>
            ) : (
              <li key={item.id}>
                {item.name}{" "}
                <button type="button" onClick={() => startRename(item)}>
                  Rinomina
                </button>
                <button type="button" onClick={() => void handleDelete(item.id)}>
                  Elimina
                </button>
              </li>
            ),
          )}
        </ul>
      )}
      <form onSubmit={(event) => void handleCreate(event)}>
        <input
          type="text"
          placeholder={`Nuovo ${title.toLowerCase()}`}
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          aria-label={`Nuovo ${title}`}
        />
        <button type="submit">Crea</button>
      </form>
    </div>
  );
}

export function OrganizationPanel(): JSX.Element {
  const {
    groups,
    loading: groupsLoading,
    error: groupsError,
    createGroup,
    renameGroup,
    deleteGroup,
  } = useGroups();
  const {
    tags,
    loading: tagsLoading,
    error: tagsError,
    createTag,
    renameTag,
    deleteTag,
  } = useTags();

  return (
    <section>
      <h2>Organizzazione</h2>
      <EntityList
        title="Group"
        items={groups}
        loading={groupsLoading}
        error={groupsError}
        onCreate={(name) => createGroup({ name })}
        onRename={(id, name) => renameGroup(id, { name })}
        onDelete={(id) => deleteGroup(id)}
      />
      <EntityList
        title="Tag"
        items={tags}
        loading={tagsLoading}
        error={tagsError}
        onCreate={(name) => createTag({ name })}
        onRename={(id, name) => renameTag(id, { name })}
        onDelete={(id) => deleteTag(id)}
      />
    </section>
  );
}
