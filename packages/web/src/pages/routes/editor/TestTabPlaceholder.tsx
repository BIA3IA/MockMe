/**
 * Tab "Test" del Route Editor (Milestone 8): solo la navigazione/il layout è
 * predisposto qui. Il Tester funzionante (`POST /api/mock-routes/:id/test`,
 * input dinamici per path/query/header/body, rendering di status/headers/
 * body/errori) arriva nel Milestone 9 — questo componente è deliberatamente
 * uno stub, non implementa alcuna esecuzione (vedi docs/roadmap.md).
 */
export interface TestTabPlaceholderProps {
  idPrefix: string;
}

export function TestTabPlaceholder({ idPrefix }: TestTabPlaceholderProps): JSX.Element {
  return (
    <div role="tabpanel" id={`${idPrefix}-panel-test`} aria-labelledby={`${idPrefix}-tab-test`}>
      <p>
        Il Tester integrato arriva nel prossimo milestone (M9): potrai costruire ed eseguire una
        richiesta reale verso questa route (path params, query, header, body) e vedere status,
        header, body ed eventuali errori di rule, senza lasciare questo editor.
      </p>
      <p>
        <small>Questa scheda non esegue ancora alcuna richiesta.</small>
      </p>
    </div>
  );
}
