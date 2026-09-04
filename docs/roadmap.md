# MockMe — Implementation Roadmap

## Readiness
Il piano è implementation-ready. Nessun blocco richiede input dell'utente prima di iniziare M1; due decisioni ("Open product decisions" nel product-spec) hanno un default raccomandato e confermabile in corso d'opera senza impatto sull'ordine dei milestone.

## Dependency overview
```
M1 (scaffold)
 └─ M2 (auth + data model)
     ├─ M3 (static CRUD + gateway)      ──┐
     │    ├─ M4 (group/tag/search/UX)     │
     │    └─ M5 (optimistic concurrency)  │
     └─ M6 (sandbox + rule execution) ────┼─ indipendente da M3/M4/M5, può procedere in parallelo dopo M2
                                           │
M3 + M6 ─────────────────────────────► M7 (placeholder resolution nel Gateway)
M4 + M6 ─────────────────────────────► M8 (Route Editor UX completo + Monaco)
M7 + M8 ─────────────────────────────► M9 (Tester integrato)
```
M6 (motore di esecuzione delle rules) è il milestone a rischio più alto e non dipende dal lavoro sulle route statiche: può essere sviluppato in parallelo a M3/M4/M5 se più persone lavorano contemporaneamente.

## Milestone 1 — Scaffold monorepo e tooling
### Objective
Avere una base eseguibile: workspace pnpm con `web`/`api`/`shared`, Postgres via Docker Compose, Drizzle collegato, Hono con due porte (Management API e Gateway) che rispondono entrambe a un health check.

### Tasks
1. Inizializzare pnpm workspace con i tre package (`web`, `api`, `shared`) e config TypeScript condivisa (`strict: true` ovunque — richiesto anche perché l'RPC di Hono lo richiede per l'inferenza corretta).
2. Configurare `api`: Hono + `@hono/node-server`, due app/porte distinte (management su una porta, gateway su un'altra), entrambe con `GET /health`.
3. Configurare `web`: Vite + React + TypeScript, shell minimale.
4. Configurare `docker-compose.yml` con servizio Postgres.
5. Configurare Drizzle (`drizzle.config.ts`, connessione, script di migrazione) senza ancora definire lo schema applicativo (verrà in M2).
6. Configurare lint/format (eslint/prettier o equivalente) e Vitest in tutti i package.

### Likely affected areas
Struttura di repository interamente nuova: `package.json` di root, `pnpm-workspace.yaml`, `apps/api` o `packages/api`, `packages/web`, `packages/shared`, `docker-compose.yml`.

### Verification
`pnpm install` termina senza errori; `pnpm dev` avvia sia il server API (entrambe le porte) sia il dev server di `web`; `curl` su entrambe le porte `/health` risponde `200`; `pnpm test` esegue (anche senza test reali ancora, solo il runner configurato).

### Completion criteria
Repository clonabile da zero che si avvia con un comando documentato e supera l'health check su entrambe le porte.

### Dependencies
Nessuna.

## Milestone 2 — Autenticazione e modello dati di base
### Objective
Utenti reali possono autenticarsi; esistono in DB le tabelle fondamentali (`users`, `environments`, `sessions`, `groups`, `tags`, `mock_routes`, `dynamic_rules`) con l'environment singleton seedato.

### Tasks
1. Definire schema Drizzle per tutte le tabelle elencate nel technical-spec (inclusi indice unico parziale su `mock_routes` e unique su `dynamic_rules.name` per environment).
2. Migrazione iniziale + script di seed dell'unico `environment`.
3. Script CLI di creazione utente admin (`create-user`), hashing password con `argon2`.
4. Endpoint `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`; sessione server-side su cookie `httpOnly`.
5. Middleware di autenticazione per il Control Plane (tutte le route `/api/*` eccetto login).
6. Pagina di login minimale in `web` + wrapper di route protette + client `hc<AppType>()` configurato.

### Likely affected areas
`packages/api/src/db/schema.ts`, `packages/api/src/auth/*`, `packages/api/scripts/create-user.ts`, `packages/web/src/pages/login`, `packages/shared/src/schemas/auth.ts`.

### Verification
Test di integrazione: login con credenziali valide/non valide, `GET /api/me` con/senza sessione, logout invalida la sessione; verifica manuale del login da browser.

### Completion criteria
Un utente creato via script può autenticarsi dalla UI e ottenere una sessione valida; un utente non autenticato riceve `401` su ogni endpoint protetto.

### Dependencies
Milestone 1.

## Milestone 3 — CRUD Mock Route statiche e Gateway happy path
### Objective
Il ciclo completo "crea route statica → interrogala via HTTP reale" funziona: questo è lo slice che dimostra per primo il valore centrale del prodotto (FR-02, FR-06, FR-07, FR-18, FR-19).

### Tasks
1. Endpoint Management API: `POST/GET/PATCH/DELETE /api/mock-routes` (senza ancora Dynamic Rules/group/tag, che arrivano in M4/M6) — validazione Zod condivisa da `shared`.
2. Enforcement dell'unicità method+path attiva sia applicativo (errore chiaro pre-insert) sia a livello DB (indice parziale, già creato in M2).
3. Modulo `router-cache`: costruzione del router Hono da tutte le route `enabled = true`, esposto come riferimento sostituibile atomicamente.
4. Hook di invalidazione: ogni create/update/delete/enable/disable che cambia lo stato "attivo" di una route ricostruisce e sostituisce il router prima di rispondere con successo al client.
5. Handler del Gateway: matching su method+path (inclusi path params), estrazione `params`/`query`, applicazione di status/headers/body configurati; `404` se nessun match.
6. UI minimale in `web`: lista route (senza filtri avanzati, arrivano in M4) + form di creazione/modifica basilare (method, path, nome, status, headers, body JSON).

### Likely affected areas
`packages/api/src/control-plane/mock-routes.ts`, `packages/api/src/runtime/router-cache.ts`, `packages/api/src/runtime/gateway.ts`, `packages/web/src/pages/routes/*`.

### Verification
Test di integrazione: creare `GET /health` e ottenere `200 {"status":"ok"}` chiamando la porta del Gateway; creare `GET /users/:id` e verificare che `GET /users/42` matchi con `params.id === "42"` mentre `POST /users/42` non matchi; tentare di creare due route attive identiche → errore; chiamata a path non esistente → `404`.

### Completion criteria
Il flow "Quickstart" del product-spec funziona end-to-end, verificabile anche manualmente con `curl`.

### Dependencies
Milestone 2.

## Milestone 4 — Group, Tag, ricerca e filtri, enable/disable
### Objective
La dashboard resta comprensibile a centinaia di route: organizzazione (FR-14) e ricerca (FR-15, FR-16, FR-17) complete.

### Tasks
1. Endpoint CRUD `/api/groups` e `/api/tags`; associazione many-to-many route↔tag.
2. Estendere il form route con selezione Group (singolo) e Tags (multipli).
3. Dashboard: barra di ricerca testuale (path/nome) + filtri combinabili (method, group, tag, enabled/disabled).
4. Toggle enabled/disabled wired alla stessa invalidazione della router-cache già introdotta in M3.

### Likely affected areas
`packages/api/src/control-plane/groups.ts`, `.../tags.ts`, `packages/web/src/pages/routes/dashboard.tsx` (ricerca/filtri), componenti di selezione group/tag nel form.

### Verification
Test di integrazione CRUD group/tag; test componente per i filtri (combinazioni method+group+tag+testo restituiscono il sottoinsieme atteso); verifica manuale che disabilitare una route la renda `404` sul Gateway mantenendola visibile in dashboard.

### Completion criteria
Con decine di route di test popolate, ogni combinazione di filtro restituisce esattamente le route attese; disable/enable aggiorna il comportamento del Gateway senza riavvio.

### Dependencies
Milestone 3.

## Milestone 5 — Concorrenza ottimistica
### Objective
Nessuna sovrascrittura invisibile su update concorrenti (FR-21).

### Tasks
1. Aggiungere controllo `WHERE id = $1 AND version = $2` (già presente in schema da M2) su tutti gli update di `mock_routes` e `dynamic_rules`; incrementare `version` ad ogni update riuscito.
2. Zero righe aggiornate → rispondere `409 STALE_VERSION` con `details.currentVersion`.
3. UI: intercettare `409` nell'editor, mostrare banner di conflitto con azione "ricarica" che rifetcha la route corrente scartando le modifiche locali non salvate.

### Likely affected areas
`packages/api/src/control-plane/mock-routes.ts` (update handler), equivalente per `dynamic-rules` (introdotto in M6, questo task si applica anche lì una volta disponibile), componente editor in `web`.

### Verification
Test di integrazione: due update sequenziali sullo stesso record con la stessa `version` di partenza — il primo riesce, il secondo riceve `409`; verifica manuale con due tab browser aperte sulla stessa route.

### Completion criteria
Il flow "Modifica concorrente" del product-spec è riproducibile e produce l'errore atteso, mai una sovrascrittura silenziosa.

### Dependencies
Milestone 3 (richiede l'update endpoint di mock-routes). Applicabile a `dynamic_rules` dopo Milestone 6.

## Milestone 6 — Motore di esecuzione sandboxed delle Dynamic Rules
### Objective
Milestone a rischio più alto: dimostrare che il codice utente TypeScript può essere compilato, validato ed eseguito in modo sicuro, isolato e limitato — indipendentemente dall'integrazione nel body delle risposte (che arriva in M7).

### Tasks
1. Modulo `rule-executor`: dato sorgente TS validato, transpila con `esbuild.transformSync`, esegue dentro un `ivm.Isolate` nuovo per invocazione con `memoryLimit` e `timeout` configurati, iniettando esclusivamente l'oggetto `context` (via `ExternalCopy`).
2. Mappatura uniforme degli errori (timeout, memory limit, eccezione applicativa) su `RULE_EXECUTION_ERROR` strutturato, mai una propagazione che termini il processo host.
3. Compile-gate server-side al salvataggio: validazione con il compiler TypeScript (`transpileModule`/`Program`), rifiuto (`RULE_COMPILE_ERROR` con diagnostica) se ci sono errori.
4. Endpoint CRUD `/api/dynamic-rules` (nome univoco per environment, sorgente, compile-gate applicato su create/update).
5. **Suite di test di sicurezza dedicata** (vedi Verification): questa è la condizione di completamento primaria del milestone, non un extra.
6. UI minimale (lista rule, textarea semplice senza Monaco — l'editor completo arriva in M8): questo milestone prova il motore, non l'esperienza di editing.

### Likely affected areas
`packages/api/src/runtime/rule-executor.ts`, `packages/api/src/control-plane/dynamic-rules.ts`, `packages/web/src/pages/rules/*` (minimale).

### Verification
- Funzionale: una rule che restituisce `request.params.id`, una che legge `request.body.username`, una che restituisce un oggetto/array/numero/boolean/null — tutte verificate con l'output atteso e il tipo preservato.
- Sicurezza (obbligatoria): asserire che dentro la rule `process`, `require`, l'accesso a filesystem e a `fetch`/rete risultano `undefined` o lanciano; un loop infinito (`while(true){}`) termina per timeout entro il limite configurato senza bloccare il processo Node ospite; uno script che alloca memoria in loop termina con errore controllato senza crash del processo; due esecuzioni concorrenti, una fallimentare e una valida, non si influenzano a vicenda (nessuno stato condiviso).
- Compile-gate: sorgente con errore di sintassi/tipo viene rifiutato al salvataggio con diagnostica leggibile.

### Completion criteria
La suite di sicurezza passa integralmente; una rule può leggere ogni campo del `MockRuleContext` (FR-10) e restituire ciascuno dei tipi richiesti (FR-09) tramite l'endpoint dedicato, indipendentemente dal fatto che sia già collegata a una route.

### Dependencies
Milestone 2 (richiede tabella `dynamic_rules`, utenti per `created_by`/`updated_by`). Indipendente da M3/M4/M5: eseguibile in parallelo.

## Milestone 7 — Risoluzione placeholder nel Gateway
### Objective
Collegare il motore di M6 al body delle risposte: le route diventano realmente dinamiche (FR-09).

### Tasks
1. Implementare il walker ricorsivo del template JSON del response body: stringa esattamente `{{name}}` → sostituzione tipizzata (risultato grezzo della rule, non stringificato); stringa contenente `{{name}}` come sotto-parte → interpolazione con `String(...)`, con `JSON.stringify` per risultati non primitivi per evitare `[object Object]`.
2. Placeholder che referenzia un nome di rule inesistente → errore di configurazione controllato (non un placeholder letterale nel body).
3. Ogni occorrenza di un placeholder esegue la rule indipendentemente (nessuna memoizzazione tra occorrenze nello stesso response, comportamento documentato).
4. Integrare il walker nella pipeline del Gateway (M3) subito prima di scrivere la risposta HTTP.
5. Estendere il logging strutturato del Gateway (già previsto nel technical-spec) per includere l'esito della risoluzione placeholder (successo/errore/nome rule coinvolta).

### Likely affected areas
`packages/api/src/runtime/gateway.ts`, nuovo `packages/api/src/runtime/placeholder-resolver.ts`.

### Verification
Test di integrazione riproducenti esattamente gli esempi del product-spec: `{{userId}}` da `params.id`, `{{username}}` da `request.body.username`, `{{currentTimestamp}}`, un placeholder che restituisce un oggetto nidificato con tipo preservato, `"Hello {{username}}"` interpolato come stringa, un placeholder con nome di rule inesistente che produce l'errore controllato atteso.

### Completion criteria
Tutti gli esempi concreti del product-spec relativi ai placeholder producono l'output atteso attraverso una chiamata HTTP reale al Gateway.

### Dependencies
Milestone 3 (pipeline Gateway) e Milestone 6 (motore di esecuzione).

## Milestone 8 — Route Editor completo (tabs + Monaco)
### Objective
Sostituire i form minimali di M3/M4/M6 con l'editor completo richiesto dal prodotto: General / Response / Dynamic Rules / Test (il tab Test arriva pienamente funzionante in M9, qui si predispone la navigazione).

### Tasks
1. Layout a tab nell'editor di route: General (nome, method, path, group, tags, stato), Response (status, headers, body JSON), Dynamic Rules (selezione/creazione rule usate dalla route).
2. Integrare Monaco (`@monaco-editor/react`) per l'editing del sorgente TS delle rule, con `typescriptDefaults.addExtraLib` che carica il `.d.ts` di `MockRuleContext` da `shared` per autocomplete su `request.body/params/query/headers`.
3. Diagnostica live in Monaco basata sul language service TS integrato (nessuna chiamata di rete per la diagnostica in editing; il compile-gate server-side di M6 resta comunque l'unica barriera reale al salvataggio).
4. Vista "quali route usano questa rule" derivata da una query sulle route il cui `response_body_template` referenzia il nome della rule (scan lato server o mantenimento di un indice derivato al salvataggio — scegliere lo scan on-demand per semplicità, dato il volume atteso).

### Likely affected areas
`packages/web/src/pages/routes/editor/*` (nuovo layout a tab), `packages/web/src/components/rule-editor/monaco-rule-editor.tsx`, `packages/shared/src/rule-context.d.ts`.

### Verification
Test di componente per ciascun tab (rendering, validazione client-side coerente con gli schemi Zod condivisi); verifica **manuale** dell'autocomplete/diagnostica Monaco in browser (esplicitamente a basso valore da automatizzare oltre il compile-gate server-side già coperto in M6).

### Completion criteria
Un utente può navigare tutte le sezioni di una route dallo stesso editor, scrivere una rule con autocomplete funzionante su `request.*`, e vedere un errore di sintassi evidenziato prima ancora di salvare.

### Dependencies
Milestone 4 (group/tag nel form), Milestone 6 (rule da selezionare/editare), Milestone 7 (per mostrare in modo coerente quali placeholder sono risolvibili).

## Milestone 9 — Tester integrato
### Objective
Un developer verifica una route (statica o dinamica) senza toccare il proprio frontend (FR-20).

### Tasks
1. Endpoint `POST /api/mock-routes/:id/test`: accetta path params/query/headers/body forniti dall'utente, esegue la stessa pipeline del Gateway (matching già noto per id, risoluzione placeholder inclusa) **in-process**, senza passare da una vera richiesta HTTP al Gateway.
2. UI tab "Test" nell'editor: input dinamici per ogni `:param` rilevato nel path, editor key/value per query e headers, editor JSON per il body.
3. Rendering di status, headers e body della risposta generata; rendering esplicito di eventuali `RULE_EXECUTION_ERROR`/`RULE_COMPILE_ERROR` con il nome della rule coinvolta.

### Likely affected areas
`packages/api/src/control-plane/mock-routes.ts` (nuovo endpoint test), `packages/web/src/pages/routes/editor/test-tab.tsx`.

### Verification
Test di integrazione sull'endpoint test per una route statica e una dinamica, incluso un caso con rule che fallisce deliberatamente (assert che l'errore sia riportato con lo stesso formato usato dal Gateway reale); verifica manuale end-to-end confrontando l'output del Tester con una chiamata `curl` reale sullo stesso path — devono coincidere.

### Completion criteria
Il flow "Creare una route dinamica" del product-spec, passo 5 ("l'utente usa il Tester per verificare il comportamento con diversi body"), è interamente eseguibile dalla UI.

### Dependencies
Milestone 7 (risoluzione placeholder), Milestone 8 (tab Test nell'editor).

## Final system verification
Percorso end-to-end unico che copre tutte le condizioni di "MVP funzionalmente completo" elencate nel product-spec, eseguito manualmente (o come script Playwright) in sequenza:
1. Due utenti diversi si autenticano e vedono lo stesso insieme di route (M2).
2. Login → crea `GET /health` statica → salva → chiamata HTTP reale sulla porta del Gateway restituisce `200 {"status":"ok"}` (M3).
3. Crea `GET /users/:id`, verifica `params.id` via una rule dedicata, chiamata reale `GET /users/42` (M3, M6, M7).
4. Crea `POST /login` la cui risposta dipende dal body, verificata nel Tester con più body diversi (M6, M7, M9).
5. Un placeholder che restituisce un oggetto produce JSON nidificato reale nel body della risposta reale (M7).
6. Una rule con errore di sintassi non può essere salvata; una rule con errore runtime produce un errore controllato visibile nel Tester senza impattare altre route (M6, M8, M9).
7. Filtra la dashboard per method+group+tag+testo (M4).
8. Disabilita una route: il Gateway risponde `404`, la route resta visibile in dashboard (M3, M4).
9. Due update concorrenti sulla stessa route: il secondo viene rifiutato con `409` (M5).

## Deferred work
Esplicitamente fuori dall'MVP (elencato anche nel product-spec, "Non-goals"): Scenarios multipli per route, simulazione di latenza/network, request matching avanzato su body/header/query, CRUD collections stateful, fake auth/pagination helper/random data generator dedicati, versioning delle route, import/export OpenAPI, GraphQL/WebSocket mocking, collaborative editing realtime, multi-environment UI, RBAC granulare, protezione del Gateway con API key/token/network policy.

**Raccomandazione per il primo lavoro post-MVP**: Request Inspector (persistenza + UI sopra il logging strutturato già introdotto in M7), per il rapporto utilità/complessità esplicitamente segnalato nella visione di prodotto — il formato di log è già stato progettato in M7 per non richiedere un ridisegno.
