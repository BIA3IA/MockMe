# MockMe — Technical Specification

## Status
Ready for implementation

## Existing-system context
Progetto greenfield: la directory di lavoro è vuota, non è un repository git, non esiste alcun vincolo da preservare. Le scelte sotto sono vincoli scelti per questa versione, non fatti osservati.

## Proposed design
Monorepo TypeScript gestito con **pnpm workspaces** (nessun Turborepo nell'MVP: tre soli package, build orchestration non ancora necessaria — si aggiunge solo se i tempi di build diventano un problema reale), con tre package:

- **`web`**: React + Vite + TypeScript. Dashboard, Route Editor, Tester.
- **`api`**: **Hono su Node.js** (non Bun — vedi "Decisions and alternatives" per la motivazione, guidata da un vincolo tecnico del sandbox delle Dynamic Rules). Contiene sia il **Control Plane** (management API) sia il **Runtime Plane** (Mock Gateway), come moduli separati nello stesso processo/deployable, in linea con l'indicazione del prodotto di non introdurre microservizi nell'MVP.
- **`shared`**: schemi Zod (unica fonte di verità per validazione/DTO), tipo `MockRuleContext` e relativo `.d.ts` usato sia a runtime (tipizzazione dell'executor) sia in editor (autocomplete Monaco).

I contratti delle management API **non** vengono duplicati manualmente tra client e server: si usa il client RPC nativo di Hono (`hc<AppType>()`), che inferisce i tipi di richiesta/risposta direttamente dalla definizione delle route lato server (confermato via Context7 sulla documentazione corrente di Hono). `shared` resta quindi deliberatamente piccolo (Zod schemas + tipo del contesto delle rules), non uno specchio di ogni DTO.

Separazione Control Plane / Runtime Plane a livello di **porta HTTP**, non solo di prefisso: la dashboard parla con la Management API su una porta (es. `4000`, prefisso `/api/*`), mentre il Mock Gateway ascolta su un'altra porta (es. `4001`) e risponde ai path **esattamente come definiti dall'utente** (nessun prefisso `/mock`). Questo garantisce, per costruzione, che qualunque path scelto da un utente per una Mock Route (incluso, ad esempio, `/health` o `/api/users`) non possa mai collidere con un endpoint reale della Management API, che vive fisicamente altrove.

## Components and responsibilities
- **`api/auth`**: login/logout/sessione, hashing password, middleware di autenticazione per il Control Plane.
- **`api/control-plane`**: CRUD di MockRoute, Group, Tag, DynamicRule; validazione via Zod; enforcement dell'unicità method+path attivo; concorrenza ottimistica.
- **`api/runtime/router-cache`**: mantiene in memoria il router compilato delle route attive; si ricostruisce e si sostituisce atomicamente ad ogni mutazione rilevante.
- **`api/runtime/gateway`**: riceve le richieste HTTP reali, effettua il matching, costruisce il `MockRuleContext`, invoca l'executor per i placeholder necessari, applica status/headers/body.
- **`api/runtime/rule-executor`**: incapsula isolated-vm; unico punto che sa come compilare/eseguire una Dynamic Rule in sandbox.
- **`api/db`**: schema Drizzle, migrazioni, query.
- **`web/dashboard`**, **`web/route-editor`**, **`web/tester`**: superfici UI corrispondenti.
- **`shared/schemas`**, **`shared/rule-context.d.ts`**: contratti condivisi.

## Data flow / state ownership
- Il database Postgres è l'unica fonte di verità persistente per route, group, tag, rule, utenti.
- Il router in memoria del Gateway è una **cache derivata**, mai la fonte di verità: viene sempre ricostruita da una query sulle route `enabled = true`. Qualsiasi mutazione dal Control Plane invalida e ricostruisce questa cache prima di rispondere con successo al client, cosi che una lettura successiva del Gateway veda sempre lo stato aggiornato in un singolo processo.
- Il Tester non ha uno stato separato: esegue la stessa pipeline di matching/esecuzione del Gateway, chiamata in-process dalla Management API (nessuna duplicazione di logica).

## Data model and migrations
ORM: **Drizzle** (non Prisma) — schema tipizzato leggero, nessun client generato pesante, accesso SQL diretto comodo per l'update con controllo di versione. Migrazioni con `drizzle-kit`.

Tabelle principali:
- `users(id, email unique, password_hash, display_name, created_at)`
- `environments(id, name)` — riga singola, seedata una volta in bootstrap; ogni risorsa sotto ha FK verso l'environment per non chiudere la porta a più environment in futuro, pur non esponendo nella UI alcuna gestione di environment multipli.
- `groups(id, environment_id, name)`
- `tags(id, environment_id, name)`
- `mock_routes(id, environment_id, method, path, name, enabled, status_code, response_headers jsonb, response_body_template jsonb, group_id nullable FK, version int default 0, created_by FK users, updated_by FK users, created_at, updated_at)`
- `mock_route_tags(mock_route_id FK, tag_id FK)` — tabella di join, molti-a-molti.
- `dynamic_rules(id, environment_id, name, source_ts text, version int default 0, created_by FK, updated_by FK, created_at, updated_at)`, unique `(environment_id, name)`.
- `sessions(id, user_id FK, expires_at, created_at)` — sessioni server-side, revocabili (vedi sezione Security).

Vincolo critico: **indice unico parziale** su `mock_routes (environment_id, method, path) WHERE enabled = true`. Questo applica FR-03 a livello di database (difesa in profondità), non solo a livello applicativo, evitando race condition tra due creazioni concorrenti.

Migrazioni: nessun dato di produzione preesistente; le migrazioni iniziali possono essere generate liberamente con `drizzle-kit generate` senza vincoli di compatibilità retroattiva.

## Interfaces and contracts
Management API (prefisso `/api`, porta dedicata, richiede sessione autenticata salvo `/api/auth/login`):
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET/POST /api/mock-routes`, `GET/PATCH/DELETE /api/mock-routes/:id`, `POST /api/mock-routes/:id/test` (esegue il Tester riusando l'engine del Gateway)
- `GET/POST /api/groups`, `PATCH/DELETE /api/groups/:id`
- `GET/POST /api/tags`, `PATCH/DELETE /api/tags/:id`
- `GET/POST /api/dynamic-rules`, `GET/PATCH/DELETE /api/dynamic-rules/:id` (il salvataggio esegue il compile-gate server-side, vedi Security)

Forma errore standard: `{ error: { code, message, details? } }`. Codici rilevanti: `STALE_VERSION` (409, update ottimistico rifiutato, `details.currentVersion` incluso per permettere un reload mirato), `RULE_COMPILE_ERROR` (422, `details.diagnostics[]`), `RULE_EXECUTION_ERROR` (500, `details.ruleName`), `DUPLICATE_ACTIVE_ROUTE` (409).

Mock Gateway (porta dedicata, path esattamente come configurati, nessuna autenticazione): risponde con lo status/headers/body configurati sulla route matched; `404` altrimenti (nessun match o route disabled).

## Security and privacy
**Trust boundary esplicita per le Dynamic Rules**, in linea con il requisito di prodotto: il codice utente non gira mai nel processo principale con accesso implicito a risorse dell'host.

Motore scelto: **isolated-vm**. Confermato via Context7 sulla documentazione corrente: un `ivm.Isolate` è un V8 heap separato con `memoryLimit` configurabile, un `Context` parte con un global scope **vuoto** (nessun accesso implicito a `require`, `process`, filesystem, rete finché non esplicitamente iniettato via `jail.setSync`), e `script.run(context, { timeout })` interrompe l'esecuzione oltre il timeout impostato. Questo soddisfa esattamente il requisito "la rule non deve ricevere accesso automatico a filesystem/env/process/moduli/rete".

Pipeline di esecuzione:
1. Al salvataggio di una rule: transpilazione/type-check server-side del sorgente TS tramite il package `typescript` (`transpileModule` con `reportDiagnostics` o un `Program` dedicato); se ci sono errori, la rule non viene salvata come valida (`RULE_COMPILE_ERROR`). La validazione client-side in Monaco è solo un aiuto UX, mai l'unica barriera.
2. A tempo di richiesta: il sorgente TS validato viene ri-transpilato a JS puro (strip dei tipi) con `esbuild.transformSync` (nessun nuovo type-check necessario qui, già garantito al salvataggio).
3. Si crea un `Isolate` (con `memoryLimit`, es. 32–64MB) e un `Context` **per invocazione** (scelta deliberatamente semplice: nessun pooling nell'MVP, elimina ogni rischio di leak di stato tra richieste; da rivedere solo se la latenza diventa un problema reale a basso volume interno).
4. Si inietta esclusivamente l'oggetto `context` (via `ivm.ExternalCopy(...).copyInto()`), nessun'altra API — né `console`, né `fetch`, né timer — salvo estensioni esplicite e deliberate in futuro.
5. Si esegue con `timeout` (es. 50–200ms); errori di timeout, di memoria (`ArrayBuffer allocation failed`) ed eccezioni applicative vengono tutti catturati e mappati su `RULE_EXECUTION_ERROR`, senza mai propagare un crash al processo host.

**Perché non altre opzioni** (dettagliato anche in Decisions and alternatives): `vm2` è deprecato e ha una storia nota di sandbox escape; `node:vm` è esplicitamente documentato come **non** un confine di sicurezza; un subprocess per invocazione darebbe isolamento OS-level ma con un costo operativo ingiustificato per un ambiente di utenti fidati interni che comunque richiede limiti tecnici hard — esattamente ciò che isolated-vm offre al giusto livello di costo/beneficio.

**Vincolo derivato**: isolated-vm è un binding nativo su V8. Bun usa JavaScriptCore, non V8: **non è compatibile**. Questo determina la scelta di Node.js come runtime del processo `api` (vedi Decisions).

Autenticazione dashboard: sessioni **server-side** (tabella `sessions`, cookie `httpOnly` + `secure` in produzione, firmato) invece di JWT stateless, per poter revocare immediatamente una sessione al logout — requisito minimo ma concreto, costo di implementazione trascurabile con Drizzle. Password hashate con `argon2` (o `bcrypt` se si preferisce una dipendenza più diffusa; argon2 è lo standard attuale raccomandato per nuovo codice).

Provisioning account (Recommended, confermabile, non bloccante): nessun self-service signup nell'MVP; account creati via script/CLI amministrativo (`pnpm --filter api run create-user`). Evita di costruire flussi di reset password/email nell'MVP senza impedire una migrazione a SSO in futuro (basta aggiungere un provider di sessione alternativo).

Il Mock Gateway non richiede autenticazione (per design di prodotto): è assunto operare in un deployment trusted/interno; qualunque protezione futura (API key, network policy) è esplicitamente fuori scope.

## External dependencies
- `hono`, `@hono/node-server`, `@hono/zod-validator` — framework HTTP, adapter Node, validazione.
- `drizzle-orm`, `drizzle-kit`, driver Postgres (`postgres` o `pg`).
- `isolated-vm` — sandbox di esecuzione (richiede build nativa: verificare in CI/Docker la presenza di toolchain C++ compatibile con la versione Node scelta).
- `typescript` — compile-gate server-side delle rules.
- `esbuild` — transpilazione veloce a runtime.
- `zod` — schemi condivisi.
- `@monaco-editor/react` (+ `monaco-editor`) — editor TS con diagnostica/autocomplete in `web`.
- `@tanstack/react-query` — data fetching/cache lato client per la Management API.
- `argon2` — hashing password.
- `vitest`, `@testing-library/react`, (opzionale) `@playwright/test` — testing.

Nessuna di queste introduce infrastruttura aggiuntiva (code, cache esterne, message broker): coerente con l'indicazione di non aggiungere componenti senza necessità concreta.

## Failure and recovery behavior
- Nessuna route attiva corrispondente → Gateway risponde `404` puro.
- Route `disabled` → trattata identicamente a "nessun match" (`404`).
- Rule con placeholder che referenzia un nome di rule inesistente → errore di configurazione controllato (`RULE_EXECUTION_ERROR` o un codice dedicato `UNKNOWN_RULE`), mai un placeholder letterale lasciato nel body.
- Timeout/memory-limit/eccezione a runtime di una rule → risposta di errore controllata sul Gateway; l'errore è isolato alla singola richiesta/route (nuovo Isolate per invocazione: nessuno stato condiviso che possa propagare il guasto ad altre richieste concorrenti).
- Update con `version` non corrente → `409 STALE_VERSION`, nessuna scrittura avviene; il client deve ricaricare lo stato corrente prima di ritentare.

## Performance / concurrency / scaling
Volume atteso basso (team interno): esecuzione sincrona per richiesta, un Isolate per invocazione, pool di connessioni Postgres piccolo (5–10) sono scelte adeguate senza ottimizzazioni premature.

**Limite noto e documentato**: la cache del router in memoria è per-processo. Se in futuro il processo `api` venisse scalato su più istanze, una mutazione su un'istanza non invaliderebbe automaticamente la cache delle altre. Per l'MVP (deployment a singola istanza, uso interno) questo non è un problema; se necessario in futuro, la soluzione più semplice è un polling leggero di un contatore di versione condiviso (o `LISTEN/NOTIFY` di Postgres), non richiesto ora.

## Observability and operations
Logging strutturato (stdout, formato JSON) su ogni richiesta del Gateway: `{ timestamp, method, path, matchedRouteId | null, statusCode, durationMs }`. Questo formato è scelto deliberatamente identico a ciò che servirà al futuro Request Inspector, cosi che quella funzionalità post-MVP aggiunga solo persistenza+UI sopra un evento che esiste già, senza ridisegnare la pipeline di logging.

## Deployment and rollout
Docker Compose (Recommended, confermabile): un servizio Postgres, un servizio `api` (espone entrambe le porte, Management API e Gateway), build statica di `web` servita da un semplice static file server (anche lo stesso processo Hono può servirla). Nessun bisogno di orchestrazione multi-nodo per l'MVP. Nessun dato preesistente da migrare: il primo deploy parte da schema vuoto + seed dell'environment singleton + creazione del primo utente admin via script.

**Requisito operativo aggiunto in M6**: il processo `api` deve girare sotto un supervisore con riavvio automatico (systemd `Restart=always`, pm2, o la policy di restart nativa di Docker/Compose `restart: unless-stopped`, già usata per `postgres` in questo file e da estendere anche al servizio `api`). Motivo concreto: `onCatastrophicError` di isolated-vm (vedi "Security and privacy") chiama deliberatamente `process.abort()` quando V8 segnala che un isolate ha perso l'integrità in modo irrecuperabile — un evento raro ma per cui continuare a servire richieste sarebbe più rischioso di un riavvio controllato. Questo è comunque un requisito implicito per qualunque servizio Node in produzione; qui è reso esplicito perché è l'unico punto del codice che termina deliberatamente il processo.

## Testing strategy
- **Unit (Vitest)**: risoluzione placeholder (whole-match preserva tipo, substring interpola a stringa, placeholder sconosciuto → errore controllato, nesting profondo), matching method+path con path params, logica di controllo versione ottimistica, validazione Zod ai bordi.
- **Sicurezza sandbox (Vitest, dedicato)**: una rule non può leggere `process`, `require`, filesystem, variabili d'ambiente, rete (assert che risultino `undefined`/lancino); un loop infinito termina per `timeout` senza bloccare il processo host; un memory-bomb produce un errore controllato senza crash del processo; due esecuzioni concorrenti (una che fallisce, una valida) non si influenzano a vicenda.
- **Integrazione (Vitest + Postgres reale, es. via Testcontainers o servizio Docker Compose dedicato ai test)**: ciclo di vita CRUD completo di route/group/tag/rule attraverso la Management API; scenario di conflitto 409; richiesta end-to-end sul Gateway per route statiche e dinamiche, su tutti i method supportati, con path params, query params, status/headers custom, `404` per route assente o disabled.
- **Frontend (Vitest + Testing Library)**: form dell'editor di route, pannello Tester (costruzione richiesta e rendering risposta/errori), filtri e ricerca in dashboard.
- **End-to-end (opzionale, Playwright)**: il golden path esplicitamente citato dalla visione di prodotto — login → nuova route statica → chiamata reale via Gateway → route dinamica → verifica nel Tester.
- **Manuale**: comportamento di autocomplete/diagnostica live di Monaco (basso valore nell'automatizzare oltre "l'array di diagnostica non è vuoto per codice invalido", già coperto a livello di compile-gate server-side).

## Decisions and alternatives

**Decisione: Node.js (non Bun) come runtime del processo `api`.**
Perché: `isolated-vm`, il motore di sandboxing scelto per soddisfare il requisito esplicito di isolamento sicuro delle Dynamic Rules, è un binding nativo su V8. Bun usa JavaScriptCore internamente, non V8, quindi `isolated-vm` non può funzionare su Bun.
Alternative considerate: Bun + `quickjs-emscripten` (QuickJS compilato in WASM, portabile su qualunque runtime JS inclusi Bun/Deno/browser). Scartata per l'MVP perché introduce un motore JS interamente separato (overhead di esecuzione maggiore, meno maturo/battle-tested per questo caso d'uso specifico) quando isolated-vm risolve lo stesso problema in modo più diretto una volta fissato Node come runtime.
Trade-off: si rinuncia alla scelta di runtime "più moderna"/Bun in favore della sicurezza e maturità del sandboxing, requisito esplicitamente non negoziabile del prodotto.

**Decisione: isolated-vm come motore di sandboxing.**
Perché: isolamento V8-level con context globale vuoto by default, `memoryLimit` e `timeout` nativi, libreria matura e ampiamente usata proprio per questo scenario (eseguire codice utente non fidato dentro un processo Node fidato).
Alternative considerate: `vm2` (deprecato, storia nota di sandbox escape — scartato); `node:vm` (esplicitamente non un confine di sicurezza secondo la documentazione Node — scartato); subprocess dedicato per invocazione con limiti OS (cgroups/ulimit) — isolamento più forte ma costo operativo/latenza ingiustificato per un requisito di "utenti fidati interni" con limiti tecnici hard, non per difendersi da un attaccante esterno.

**Decisione: Hono RPC (`hc<AppType>()`) invece di un layer contratti separato (es. tRPC, ts-rest, OpenAPI codegen).**
Perché: elimina la duplicazione manuale di tipi richiesta dal requisito di prodotto senza aggiungere una dipendenza ulteriore, dato che il backend è già Hono; confermato che questo pattern non richiede alcun passo di code-generation.
Alternative considerate: ts-rest/tRPC (aggiungono un layer di astrazione ridondante sopra un framework — Hono — che offre già questa garanzia nativamente); OpenAPI + codegen (più cerimonia, utile principalmente se serve un contratto consumabile da client esterni non-TS, non richiesto nell'MVP).

**Decisione: router del Gateway ricostruito e sostituito atomicamente ad ogni mutazione ("rebuild-and-swap"), costruito sopra il router nativo di Hono.**
Perché: il router di Hono è pensato per la registrazione append-only e supporta già nativamente path params (`:id`) con matching efficiente; ricostruirlo interamente ad ogni mutazione evita di reimplementare un matcher custom (es. con `path-to-regexp`) e resta economico alla scala attesa (centinaia di route, mutazioni non frequenti rispetto alle letture).
Alternative considerate: matcher custom con `path-to-regexp` (dipendenza aggiuntiva senza reale beneficio dato che Hono offre già questa funzionalità); mutazione incrementale del router (non supportata in modo pulito dall'API pubblica di Hono).

**Decisione: Drizzle ORM invece di Prisma.**
Perché: schema tipizzato leggero, nessun client generato pesante da mantenere in sync, accesso SQL comodo per l'update condizionato su `version` richiesto dalla concorrenza ottimistica.
Alternative considerate: Prisma (valida alternativa, più familiare per alcuni team, ma più pesante e con un client generato che aggiunge un passo di build in più senza benefici concreti qui).

**Decisione: sessioni server-side invece di JWT stateless.**
Perché: revoca immediata al logout con costo di implementazione trascurabile (una tabella in più), requisito minimo di audit già soddisfatto da `created_by`/`updated_by`.
Alternative considerate: JWT firmato stateless (più semplice da scalare su più istanze, ma non revocabile senza un layer di blacklist che ne annulla il vantaggio principale).

## Open technical blockers
Nessun blocco tecnico non risolvibile con le informazioni disponibili. Le due voci in "Open product decisions" del product-spec (provisioning account, target di deployment) hanno un default raccomandato qui sopra e non bloccano l'inizio dell'implementazione.
