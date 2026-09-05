/**
 * Tab "General" del Route Editor (Milestone 8): nome, method, path, Group
 * (singolo, opzionale, FR-14), Tags (multipli, FR-14) e stato
 * enabled/disabled. Stessi campi già presenti nel form minimale di M3/M4,
 * spostati qui senza cambio di comportamento.
 */
import type { ChangeEvent } from "react";
import { HTTP_METHODS, type Group, type HttpMethod, type Tag } from "@mockme/shared";

export interface GeneralTabValues {
  method: HttpMethod;
  path: string;
  name: string;
  groupId: string;
  tagIds: string[];
  enabled: boolean;
}

export interface GeneralTabProps {
  idPrefix: string;
  values: GeneralTabValues;
  groups: Group[];
  tags: Tag[];
  onChange: <K extends keyof GeneralTabValues>(field: K, value: GeneralTabValues[K]) => void;
}

export function GeneralTab({ idPrefix, values, groups, tags, onChange }: GeneralTabProps): JSX.Element {
  function handleTagsChange(event: ChangeEvent<HTMLSelectElement>): void {
    onChange("tagIds", Array.from(event.target.selectedOptions, (option) => option.value));
  }

  return (
    <div role="tabpanel" id={`${idPrefix}-panel-general`} aria-labelledby={`${idPrefix}-tab-general`}>
      <div>
        <label htmlFor={`${idPrefix}-method`}>Method</label>
        <select
          id={`${idPrefix}-method`}
          value={values.method}
          onChange={(event) => onChange("method", event.target.value as HttpMethod)}
        >
          {HTTP_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-path`}>Path</label>
        {/*
          Deliberatamente senza `required`: la validazione HTML5 nativa
          intercetterebbe il submit prima ancora che il gestore del form
          giri, mostrando il messaggio generico del browser invece
          dell'errore Zod condiviso col server ("Il path è obbligatorio.").
          L'unica fonte di verità per la validazione resta lo schema
          `createMockRouteRequestSchema` (vedi RouteEditor.tsx).
        */}
        <input
          id={`${idPrefix}-path`}
          type="text"
          placeholder="/users/:id"
          value={values.path}
          onChange={(event) => onChange("path", event.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-name`}>Nome (opzionale)</label>
        <input
          id={`${idPrefix}-name`}
          type="text"
          value={values.name}
          onChange={(event) => onChange("name", event.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-group`}>Group (opzionale)</label>
        <select
          id={`${idPrefix}-group`}
          value={values.groupId}
          onChange={(event) => onChange("groupId", event.target.value)}
        >
          <option value="">— Nessuno —</option>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-tags`}>Tags (opzionali, selezione multipla)</label>
        <select
          id={`${idPrefix}-tags`}
          multiple
          value={values.tagIds}
          onChange={handleTagsChange}
          size={Math.min(5, Math.max(3, tags.length))}
        >
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${idPrefix}-enabled`}>
          <input
            id={`${idPrefix}-enabled`}
            type="checkbox"
            checked={values.enabled}
            onChange={(event) => onChange("enabled", event.target.checked)}
          />
          Abilitata
        </label>
      </div>
    </div>
  );
}
