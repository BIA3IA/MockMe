# MockMe — Product Specification

## Status
Ready for implementation

## Problem
Durante lo sviluppo frontend, l'integrazione tra servizi, i test e la prototipazione, un client deve spesso lavorare contro un'API che non esiste ancora, è incompleta, instabile o difficile da portare in determinati stati. Costruire un backend temporaneo ad-hoc per ogni caso è lento e viene rifatto ogni volta da zero.

## Outcome
Un team di developer può definire in pochi secondi un endpoint HTTP realmente interrogabile che risponde in modo statico, e può far evolvere la stessa route verso un comportamento dinamico (dipendente da path/query/body/header della richiesta) scrivendo piccole regole TypeScript, senza mai dover implementare un backend reale.

## Users and actors
- **Developer del team**: crea, modifica, disabilita, elimina ed esegue query verso Mock Route. Utente principale della dashboard.
- **Frontend/QA developer**: consuma il Mock Gateway da un'applicazione client in sviluppo, senza mai accedere alla dashboard.
- **Sistema (Mock Gateway)**: attore non umano che riceve richieste HTTP reali e produce risposte mockate.

Tutti gli utenti umani autenticati appartengono allo stesso, unico environment condiviso (nessuna organizzazione, workspace o tenant separato nell'MVP).

## Scope
- Autenticazione individuale su un unico environment condiviso.
- CRUD completo di Mock Route: method, path (con path params), nome, stato enabled/disabled, response status/headers/body JSON, Group singolo, Tags multipli.
- Path parameters e query parameters resi disponibili al matching e alle Dynamic Rules.
- Response statiche senza alcuna programmazione richiesta.
- Dynamic Rules TypeScript riutilizzabili, referenziate tramite placeholder `{{name}}` nel response body, con sostituzione tipizzata (non solo stringhe).
- Contesto di richiesta completo esposto alle rules (method, path, params, query, headers, body, timestamp).
- Sandboxing sicuro dell'esecuzione delle rules, con timeout e limiti di memoria.
- Organizzazione tramite Group (flat, uno per route) e Tags (multipli).
- Ricerca e filtri in dashboard (path/nome, method, group, tag, stato).
- Mock Gateway HTTP reale, separato dalle management API, senza autenticazione, che risolve method+path verso una route attiva.
- Tester integrato per costruire ed eseguire richieste verso una route direttamente dall'editor.
- Concorrenza ottimistica sugli update (nessuna sovrascrittura invisibile).
- Audit minimo: chi ha creato/modificato l'ultima volta ciascuna risorsa.

## Non-goals
Esplicitamente fuori dall'MVP (da rivalutare solo dopo aver validato il core):
- Multi-tenancy, organizzazioni, workspace multipli, billing.
- RBAC granulare (owner/admin/editor/viewer): tutti gli utenti autenticati hanno gli stessi permessi.
- Gruppi annidati (nested folders).
- Scenarios multipli per la stessa route (success/error/slow/ecc.).
- Simulazione di latenza/network conditions.
- Request matching avanzato su body/header/query (oltre al semplice method+path).
- CRUD collections stateful / stato persistente delle entità mockate.
- Fake authentication, pagination helper, random data generator dedicati.
- Request history / Request Inspector persistente (fortemente raccomandato subito dopo l'MVP, non incluso in questa versione).
- Versioning delle route, import/export OpenAPI, GraphQL mocking, WebSocket mocking.
- Collaborative editing realtime.
- Protezione del Mock Gateway con API key/Bearer/network policy (deployment assunto trusted/interno).

## User flows

### Flow: Quickstart — creare una route statica
1. L'utente autenticato apre la dashboard e clicca "Nuova route".
2. Seleziona method (es. `GET`), inserisce path (es. `/health`), nome opzionale.
3. Inserisce status code (`200`) e response body JSON (`{"status":"ok"}`).
4. Salva. La route appare enabled nella lista.
5. L'utente copia l'URL del Mock Gateway + path e la interroga con un client HTTP reale, ottenendo la risposta configurata.

Stati da gestire: path/method mancanti (validazione bloccante), path+method già attivo su un'altra route (errore bloccante al salvataggio), salvataggio riuscito (conferma + redirect all'editor).

### Flow: Creare una route dinamica
1. L'utente crea una route (es. `POST /login`).
2. Nel body della risposta inserisce placeholder, es. `{"token": "{{authToken}}", "user": "{{currentUser}}"}`.
3. Crea (o riusa) le Dynamic Rules `authToken` e `currentUser`, scrivendo codice TypeScript che legge `request.body`.
4. L'editor segnala eventuali errori di compilazione prima del salvataggio.
5. L'utente usa il Tester integrato per verificare il comportamento con diversi body di richiesta.
6. Salva la route. Il Mock Gateway ora risponde eseguendo le rules ad ogni richiesta reale.

Stati da gestire: rule che non compila (blocco salvataggio, errore visibile inline), rule che referenzia un nome placeholder inesistente (errore di configurazione controllato), errore runtime della rule durante l'esecuzione reale (risposta di errore controllata, non crash del processo, errore visibile nel Tester/Inspector).

### Flow: Modifica concorrente
1. Due developer aprono la stessa route in editor.
2. Il primo salva una modifica.
3. Il secondo tenta di salvare una modifica basata sulla versione precedente.
4. Il sistema rifiuta l'update (conflitto di versione) e la UI informa l'utente che la route è stata modificata da qualcun altro, offrendo di ricaricare.

### Flow: Ricerca e disabilitazione
1. L'utente cerca una route parziale (es. `/internal/student/reservations`).
2. Filtra ulteriormente per method e/o group e/o tag.
3. Trova la route, la disabilita temporaneamente senza eliminarla.
4. Il Mock Gateway ora risponde `404` per quella combinazione method+path finché non viene riabilitata.

## Functional requirements
- **FR-01** Autenticazione individuale (login/logout) su un unico environment condiviso; nessuna funzionalità di creazione/gestione di altri environment nella UI.
- **FR-02** CRUD di Mock Route: create, read, update, disable/enable, delete.
- **FR-03** L'identità di una route è la coppia (method, path). Non possono esistere due route **attive** con la stessa coppia nello stesso environment; possono coesistere method diversi sullo stesso path.
- **FR-04** Supporto a path parameters (`:id`) esposti come `params` nel contesto di richiesta.
- **FR-05** Supporto a query parameters esposti come `query` nel contesto di richiesta.
- **FR-06** Response configurabile: status code HTTP arbitrario (non limitato a una lista fissa), header key/value multipli, body JSON opzionale (assente per risposte come `204`).
- **FR-07** Una route puramente statica deve essere creabile senza scrivere alcun codice.
- **FR-08** Dynamic Rules: entità con nome univoco (nell'environment) e sorgente TypeScript, riutilizzabili da più route contemporaneamente.
- **FR-09** Placeholder `{{name}}` nel response body risolti ricorsivamente: se una stringa è **esattamente** `{{name}}`, il valore restituito dalla rule sostituisce il nodo preservandone il tipo (string/number/boolean/null/object/array); se il placeholder compare **dentro** una stringa più ampia, il risultato viene convertito a stringa e interpolato.
- **FR-10** Il contesto passato a una Dynamic Rule contiene almeno: method, path, params, query, headers, body della richiesta, timestamp.
- **FR-11** L'editor delle rules mostra diagnostica di compilazione TypeScript prima del salvataggio; una rule che non compila non può essere salvata come valida.
- **FR-12** Un errore a runtime in una rule viene intercettato, produce una risposta di errore controllata verso il chiamante del Gateway, è visibile nell'interfaccia (Tester) e non ha impatto su altre route o richieste concorrenti.
- **FR-13** L'esecuzione delle rules avviene in un runtime isolato senza accesso implicito a filesystem, env vars, database di MockMe, `process`, moduli Node, rete; con timeout di esecuzione e limite di memoria configurati.
- **FR-14** Ogni route appartiene a zero o un Group (flat, nessuna gerarchia) e a zero o più Tags.
- **FR-15** La dashboard supporta ricerca testuale (path/nome) e filtri combinabili per method, Group, Tag, stato enabled/disabled.
- **FR-16** Ogni route ha un nome descrittivo opzionale, mostrato in dashboard accanto a method/path.
- **FR-17** Una route disabled resta visibile/configurabile in dashboard ma il Mock Gateway la tratta come non esistente (`404`).
- **FR-18** Il Mock Gateway risolve ogni richiesta reale verso l'unica route attiva compatibile per method+path, esegue le eventuali Dynamic Rules necessarie, e applica status/headers/body configurati. Nessuna autenticazione richiesta per usare il Gateway.
- **FR-19** Se nessuna route attiva corrisponde, il Gateway risponde `404`.
- **FR-20** Il Tester integrato consente di costruire una richiesta (path params, query params, headers, body) per una specifica route ed eseguirla realmente attraverso lo stesso motore usato dal Gateway, mostrando status, headers, body ed eventuali errori di rule.
- **FR-21** Gli update di una risorsa (Mock Route, Dynamic Rule, ecc.) usano un controllo di concorrenza ottimistica: un update basato su una versione non più corrente viene rifiutato con un errore riconoscibile dal client.
- **FR-22** Ogni risorsa principale mantiene createdBy/updatedBy e timestamp di creazione/modifica.

## Constraints
- Stack end-to-end TypeScript (frontend React, backend Hono).
- Persistenza su PostgreSQL.
- Il Mock Gateway è assunto operare in un deployment trusted/interno; non è richiesta protezione per esporlo pubblicamente in questa versione.
- Scala attesa: piccolo team interno, centinaia (non milioni) di route, basso volume di richieste — non è un requisito di questa versione ottimizzare per alto throughput multi-istanza.
- Le Dynamic Rules sono codice scritto da utenti dell'organizzazione ma devono comunque essere trattate come una trust boundary separata dal processo principale (richiesta esplicita, non negoziabile).

## Assumptions
- Il team è sufficientemente piccolo da non richiedere self-service signup: il provisioning account può avvenire per creazione manuale/admin (da confermare, non bloccante — vedi technical-spec).
- Un singolo processo/istanza del backend è sufficiente per l'uso interno previsto nell'MVP.
- Non esiste ancora alcun codice o infrastruttura pregressa da rispettare (progetto greenfield, directory di lavoro vuota, non è un repository git).

## Acceptance criteria
- Due utenti diversi possono autenticarsi e vedere lo stesso insieme di route (FR-01).
- Creare `GET /health` → `200` `{"status":"ok"}` senza scrivere codice, e interrogarlo con un client HTTP reale ottenendo esattamente quella risposta (FR-02, FR-06, FR-07, FR-18).
- Creare `GET /users/:id` e chiamare `GET /users/42` rende `params.id === "42"` disponibile a una rule associata (FR-04, FR-09, FR-10).
- Creare `POST /login` la cui risposta dipende dal body ricevuto, verificabile nel Tester con body diversi che producono risposte diverse (FR-09, FR-10, FR-20).
- Un placeholder che restituisce un oggetto produce JSON nidificato reale, non una stringa `[object Object]` (FR-09).
- Una rule che non compila blocca il salvataggio con errore visibile in editor (FR-11).
- Una rule che va in errore a runtime non fa crashare il processo e produce un errore controllato visibile nel Tester (FR-12).
- Un test di sicurezza dimostra che una rule non può leggere `process.env`, il filesystem, o effettuare chiamate di rete (FR-13).
- Disabilitare una route la rende `404` sul Gateway pur restando visibile in dashboard (FR-17, FR-19).
- Due update concorrenti sulla stessa route: il secondo, basato su versione stale, viene rifiutato (FR-21).
- Filtrare la dashboard per method+group+tag+testo restituisce solo le route pertinenti (FR-15).

## Open product decisions
- **Meccanismo di provisioning account**: self-service, creazione admin/CLI, o SSO aziendale? Il documento tecnico propone un default (creazione manuale/CLI, nessun self-signup) esplicitamente confermabile senza bloccare l'implementazione, come indicato dalla richiesta originale ("può essere deciso durante l'implementazione").
- **Target di deployment concreto** (VM interna via Docker Compose vs altro): il documento tecnico propone Docker Compose come default a basso rischio; da confermare se esiste già uno standard interno del team.
