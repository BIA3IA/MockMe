# MockMe 2 — Specifica tecnica

## Status
Pianificazione completa. I rischi principali sono stati provati prima e durante il milestone 1: gli esiti sono in [Verifiche del milestone 1](#verifiche-del-milestone-1).

Il comportamento del prodotto sta in [product-spec](product-spec.md), l'ordine dei lavori in [roadmap](roadmap.md). La specifica precedente si legge con `git show 790f76b:docs/technical-spec.md`.

## Contesto esistente
Il monorepo pnpm attuale ha `packages/api` (Hono 4, Drizzle, Postgres, `isolated-vm`), `packages/web` (React 18, Vite, Monaco) e `packages/shared`. Management API e Gateway girano nello stesso processo su due porte.

**Si riusano come conoscenza e casi di test**:
- i tentativi di fuga di `packages/api/test/rule-executor-security.test.ts`;
- il tester che passa dalla stessa pipeline del Gateway (`runtime/route-tester.ts`);
- la concorrenza ottimistica con `expectedVersion` e 409 `STALE_VERSION` (`control-plane/optimistic-update.ts`);
- le due porte separate.

**Si abbandonano** Postgres, i placeholder `{{nome}}`, le rule come entità e l'ambiente unico condiviso. Oggi `isolated-vm` gira nel processo principale, che ha accesso a database e segreti: in MockMe 2 non deve più succedere.

Non ci sono dati da migrare. La versione 2 parte da un database vuoto.

## Architettura

```
browser ──► :4000 Dashboard + Management API ─┐
                                              ├─ processo server ── SQLite (/data)
frontend ─► :4001 Gateway ────────────────────┘      │        │
                                                     │ IPC    │ API TypeScript
                                              runner (1..n)   processo tsc nativo
                                              isolated-vm
```

Un container, un processo server, processi figli per eseguire il codice degli utenti e controllarne i tipi.

### Struttura del repo
| Cartella | Contenuto |
| --- | --- |
| `apps/server` | Management API, Gateway, autenticazione, database, compilazione |
| `apps/dashboard` | SPA React |
| `packages/runner` | Processo sandbox e client IPC. Non importa niente da `apps/server` |
| `packages/sdk` | Tipi e funzioni che gli handler importano da `mockme` |
| `packages/contracts` | Schemi Zod e tipi condivisi tra server e dashboard |

Le cartelle `packages/{api,web,shared}` restano finché il milestone 2 non le sostituisce.

### Stack
| Parte | Scelta | Versione vista il 23/12/2026 |
| --- | --- | --- |
| Runtime | Node.js | 26 |
| HTTP | Hono + `@hono/node-server` | 5.0.5, 2.1.13 |
| Database | SQLite, `better-sqlite3`, Drizzle | 13.2.0, 0.45.4 |
| Autenticazione | Better Auth, `@better-auth/sso` per OIDC | 1.7.31 |
| Sandbox | `isolated-vm` | 7.0.3 |
| Tipi e bundle | TypeScript, esbuild | 7.1.2, 0.28.2 |
| Dashboard | React, Vite, TanStack Router e Query, Tailwind, shadcn/ui, Monaco | 19.3.1, 8.4.5, 1.172.0, 5.108.9, 4.3.5 |
| Validazione | Zod | 4.6.7 |
| Lint e formato | Biome | 2.6.11 |
| Test | Vitest, Playwright | 5.1.2, da fissare |

## Componenti e responsabilità
- **Management API** (`/api/*`, porta 4000): sessione utente, permessi, modifiche. Serve anche i file della dashboard. È l'unica a scrivere le configurazioni.
- **Gateway** (porta 4001): risolve progetto, sessione, route e variante, applica CORS e limiti, chiama il runner, registra la richiesta. Non conosce gli utenti.
- **Compilatore**: genera i tipi, controlla il progetto, crea i bundle e le source map.
- **Pool di runner**: avvia, sorveglia e sostituisce i processi sandbox.
- **Runner**: riceve bundle e dati, restituisce un risultato. Non riceve mai segreti, percorsi o riferimenti al database.
- **Dashboard**: non contiene regole di sicurezza. Tutto è riverificato dal server.

## Flussi

### Richiesta a un mock
1. Dal primo segmento del path si ricavano progetto e sessione: `/{slug}` o `/{slug}~{sessione}`. Senza nome vale la sessione comune, che si chiama `default`. Il resto è il path della route.
2. Se il resto inizia con `/__mockme/` si va alle [operazioni di sessione](#operazioni-di-sessione-sul-gateway).
3. Si risolve la route sulla tabella in memoria della revisione corrente. OPTIONS senza route esplicita con gli header di preflight riceve 204; HEAD senza route esplicita usa GET.
4. Si sceglie la variante: scelta della sessione, poi scenario attivo, poi predefinita.
5. Variante statica: la risposta è già pronta, senza runner.
6. Handler: si entra nella coda della sessione, si legge lo stato, si esegue nel runner, si salva lo stato se è cambiato, si esce dalla coda.
7. Si attende il ritardo **fuori dalla coda**, si risponde e si aggiunge la richiesta alla cronologia.

La coda per `(progetto, sessione)` garantisce FR-23 senza transazioni aperte durante l'esecuzione. Il prezzo è che gli handler della stessa sessione vanno uno alla volta, ognuno per al massimo 500 ms, o 2 s quando il runner va ucciso. Anche ripristino, cambio di scenario e scadenza della sessione passano dalla coda, così un handler in corso non riscrive lo stato appena ripristinato.

### Salvataggio
Tutte le modifiche a route e file passano da un **changeset**, cioè un elenco di creazioni, modifiche ed eliminazioni con le versioni attese.

1. Validazione dei campi e delle versioni attese.
2. Controllo dei tipi sull'intero progetto con le modifiche applicate in memoria.
3. Bundle delle varianti toccate, direttamente o tramite file condivisi.
4. Se cambia `state.ts`, esecuzione nel runner per ottenere il nuovo stato iniziale.
5. Transazione unica: verifica che la revisione del progetto sia ancora quella controllata, scrittura, `revision + 1`.
6. Sostituzione della tabella in memoria con un unico assegnamento.

Se al punto 5 la revisione è cambiata si riparte dal punto 1, fino a 3 volte, poi 409. Serve perché due modifiche valide da sole possono essere incompatibili insieme.

Le sessioni esistenti tengono il proprio stato anche quando cambia `state.ts`: la dashboard segnala che non è allineato e propone il ripristino.

### Fonti di verità
| Dato | Fonte | Copie |
| --- | --- | --- |
| Configurazione del progetto | SQLite | Tabella delle route in memoria, ricostruita all'avvio |
| Bundle | SQLite | Nessuna: arriva al runner con la richiesta |
| Stato di sessione | SQLite | Nessuna: letto a ogni handler |
| Testo non ancora salvato | Browser (`localStorage`) | Nessuna |

## Modello dati
Identificativi UUIDv7, date in millisecondi UTC. `user`, `session`, `account` e `verification` appartengono a Better Auth.

| Tabella | Campi principali | Vincoli |
| --- | --- | --- |
| `user_profile` | `user_id`, `is_admin` | L'ultimo admin non si può rimuovere |
| `invite` | hash del token, ruolo, progetto, scadenza, uso | Monouso |
| `project` | `slug`, nome, `revision`, scenario predefinito, header da nascondere | `slug` unico, `[a-z0-9-]{1,40}` |
| `project_member` | `project_id`, `user_id`, `role` | Chiave doppia |
| `route` | metodo, path, chiave di conflitto, nome, gruppo, tag, accesa, `version` | Unico `(project, metodo, chiave)` tra le accese |
| `variant` | `route_id`, nome, tipo, risposta statica o sorgente, bundle, source map, `default`, origine, `version` | Una sola predefinita per route |
| `file` | percorso (`state.ts`, `lib/**`), sorgente, `version` | Unico `(project, percorso)` |
| `scenario`, `scenario_variant` | nome; route → variante | Unico `(scenario, route)` |
| `mock_session` | nome, stato JSON, revisione dello stato iniziale, scenario, ultimo uso | Unico `(project, nome)` |
| `session_variant` | route → variante per una sessione | Unico `(sessione, route)` |
| `request_log` | esito, durata, richiesta, risposta, log, errore | Ultime 500 per progetto, 24 ore |

La chiave di conflitto è il path con i nomi dei parametri rimossi, così `/ordini/:id` e `/ordini/:codice` risultano uguali. `variant` esiste dal milestone 2, anche se gli scenari arrivano nel 4: aggiungerla dopo costringerebbe a migrare.

SQLite usa WAL, `foreign_keys=ON` e `busy_timeout`. Le migrazioni Drizzle partono all'avvio, prima di aprire le porte, dopo una copia automatica del database. Se una migrazione fallisce il server non parte. Per tornare indietro si ripristinano copia e immagine precedente: non ci sono migrazioni inverse.

## Interfacce e contratti

### Handler
```ts
interface MockContext<Body, Params, State> {
  method: string
  path: string
  params: Params
  query: Record<string, string | string[] | undefined>
  headers: Record<string, string | undefined> // nomi minuscoli
  cookies: Record<string, string | undefined>
  body: Body
  state: State                                // modificabile
  session: string
  reply(status: number, body?: unknown, options?: {
    headers?: Record<string, string | string[]>
    delay?: number
  }): Reply
}
```

- Body in ingresso: JSON, form URL-encoded, testo; form multipart con campi e metadati dei file, senza contenuto. JSON non valido risponde 400 prima dell'handler.
- Body in uscita: un valore JSON diventa `application/json`; una stringa con `content-type` esplicito resta testo; `undefined` significa senza body.
- Stato e risposta devono essere serializzabili in JSON. Altrimenti è un errore dell'handler.
- `console.log` finisce nella cronologia. `mockme` esporta `defineState`, `uuid`, `random` e, dal milestone 4, `fake`.

### Tipi generati
Ogni progetto è un albero virtuale di file, uguale nel server, in Monaco e nella futura CLI:

```
state.ts
lib/prezzi.ts
routes/<route>/$types.ts      generato: params dal path, body da OpenAPI, state da state.ts
routes/<route>/<variante>.ts
```

`import { mock } from "./$types"` dà a ogni route i propri tipi senza variabili globali in conflitto. Si importano solo file del progetto e `mockme`.

### Management API
JSON sotto `/api`, client tipizzato di Hono, schemi in `packages/contracts`. Le operazioni principali:

| Operazione | Ruolo minimo |
| --- | --- |
| `GET /projects`, `GET /projects/:id` | viewer |
| `POST /projects/:id/changes` | editor |
| `POST /projects/:id/check` (tipi, senza salvare) | editor |
| `POST /projects/:id/test` | editor |
| `POST /projects/:id/import`, con `dryRun` | editor |
| `POST /projects/:id/sessions/:name/{reset,scenario,variant}` | viewer |
| `GET /projects/:id/requests`, `/requests/stream` (SSE) | viewer |
| `/projects/:id/members`, impostazioni, eliminazione | owner |
| `POST /projects`, inviti all'istanza | admin |

Errori: `{ error: { code, message, details? } }`. Codici stabili: `VALIDATION`, `TYPE_ERRORS` (422, con file, riga, colonna), `ROUTE_CONFLICT`, `STALE_VERSION` (409), `FORBIDDEN`, `NOT_FOUND`.

### Errori del Gateway
Stesso formato più l'header `x-mockme-error: <codice>`, così un 500 simulato non si confonde con uno di MockMe.

| Codice | Status |
| --- | --- |
| `PROJECT_NOT_FOUND`, `ROUTE_NOT_FOUND` (con suggerimenti) | 404 |
| `INVALID_SESSION` | 400 |
| `INVALID_BODY` | 400 |
| `BODY_TOO_LARGE` | 413 |
| `HANDLER_ERROR`, `INVALID_REPLY`, `STATE_TOO_LARGE` | 500 |
| `HANDLER_TIMEOUT`, `HANDLER_MEMORY` | 500 |
| `SESSION_LIMIT` | 429 |
| `BUSY` | 503 |

### Operazioni di sessione sul Gateway
- `POST /{slug}~{sessione}/__mockme/reset`
- `POST /{slug}~{sessione}/__mockme/scenario` con `{ "name": "…" }` oppure `null`

Sulla sessione comune rispondono 403. Il prefisso `/__mockme/` è riservato e nessuna route può usarlo.

### CORS
Il Gateway riflette `Origin`, consente credenziali e gli header richiesti, espone tutti gli header della risposta e aggiunge `Vary: Origin`. Vale anche per gli errori, altrimenti il browser li nasconderebbe. Se un handler imposta un header CORS, vince il suo. La Management API non abilita il CORS.

### Limiti
| Limite | Valore iniziale |
| --- | --- |
| CPU di un handler / tempo totale | 200 ms / 500 ms |
| Memoria di un isolate | 32 MB; il processo viene chiuso se cresce di oltre 96 MB durante un job |
| Avvio di un runner | 10 s |
| Attesa del processo principale prima di uccidere il runner | 2 s |
| Body in ingresso / in uscita | 1 MB / 5 MB |
| Header di una risposta, tutti insieme | 16 KB |
| Stato di una sessione | 1 MB |
| Sessioni con nome per progetto | 200 |
| Handler in coda per sessione | 50 |
| Ritardo massimo | 30 s |
| Controllo dei tipi / bundle di un file | 10 s / 10 s |
| Body conservato in cronologia | 64 KB |

## Sicurezza e privacy

### Confini di fiducia
1. **Internet → Gateway**: nessuna autenticazione, per scelta. Valgono i limiti qui sopra. Per restringere l'accesso si usano rete o reverse proxy.
2. **Browser → Management API**: sessione Better Auth, permessi controllati a ogni operazione, `Origin` verificato su ogni modifica.
3. **Codice dell'editor → server**: il confine più delicato.

### Sandbox
- Un isolate nuovo per ogni richiesta. Nessun oggetto di `isolated-vm` passa al codice dell'utente; entrano ed escono solo dati copiati.
- Il runner parte con ambiente vuoto e con i permessi di Node ridotti (`--permission`): legge solo la propria cartella e i moduli di `isolated-vm`, niente rete, scrittura o processi figli.
- `WebAssembly` non è disponibile: la sua memoria sfugge al limite dell'isolate.
- Se il runner non risponde, non si avvia in tempo o finisce la memoria, il processo principale lo uccide e ne avvia un altro.

`isolated-vm` è in manutenzione e il suo README raccomanda di usarlo in un processo separato. `--permission` però non ferma chi sfruttasse una falla nativa di V8: quel codice girerebbe con lo stesso utente del server e potrebbe leggere il volume. Per questo vale l'assunzione A-01, e il protocollo IPC non presuppone la stessa macchina: chi vuole più isolamento potrà mettere il runner in un container senza volume. L'interfaccia `HandlerRuntime` permette anche di cambiare motore.

### Compilatore
Riceve un file system virtuale che contiene solo il progetto, `mockme` e le librerie standard di TypeScript. esbuild risolve gli import solo da quell'albero. Un controllo che supera il limite viene interrotto e il processo riavviato.

Alcune forme esbuild le risolve da solo, leggendo il disco senza passare dagli import del progetto: `import()` e `require` con un percorso calcolato e i commenti `sourceMappingURL`. Il compilatore rifiuta quindi ogni `import()`, ogni `require` e ogni `sourceMappingURL`, con file e riga. Le build vanno una alla volta con un limite di 10 s; se esbuild si blocca o cade, il file risulta in errore e la build successiva usa un processo nuovo.

### Cookie e hostname
I cookie si condividono tra porte dello stesso host. Se dashboard e mock usassero lo stesso hostname, il cookie di accesso arriverebbe al Gateway e un handler potrebbe leggerlo. Difese:
- hostname diversi obbligatori in produzione; il server controlla le due URL configurate e si rifiuta di partire se coincidono, salvo `ALLOW_SHARED_HOST=true`;
- il Gateway toglie comunque i cookie della dashboard da richieste, cronologia e `Set-Cookie`.

### Dati
- Header sensibili nascosti prima della scrittura, non solo in visualizzazione. Body e query non sono analizzati: la dashboard lo dice, e un progetto può disattivarne il salvataggio.
- Token di invito e configurazione salvati come hash, monouso, con scadenza.
- `MOCKME_SECRET` è obbligatorio e non viene mai scritto nei log.
- Il proxy (FR-34) e i webhook (FR-37) accettano solo host in un elenco deciso dall'admin. Elenco vuoto: funzione spenta. L'indirizzo si verifica anche dopo la risoluzione DNS e a ogni redirect.

## Errori e ripristino
| Situazione | Comportamento |
| --- | --- |
| Runner morto | La richiesta in corso fallisce, il pool ne avvia un altro. Nessun nuovo tentativo automatico |
| Tutti i runner occupati | Attesa breve in coda, poi `BUSY` |
| Compilatore non disponibile | I mock continuano a rispondere. Si bloccano solo i salvataggi di codice |
| Disco pieno | Le risposte statiche continuano. Handler che modificano lo stato e salvataggi danno errore |
| Scrittura della cronologia fallita | La risposta parte lo stesso, l'errore va nei log |
| Client disconnesso durante il ritardo | Il ritardo si annulla. Lo stato già salvato resta |
| Arresto del container | Niente nuove richieste, attesa di quelle in corso fino a 10 s, chiusura del database |

## Prestazioni
Misure della prova del 23 dicembre 2026, su un laptop con Node 26.15.0. Indicano la fattibilità, non sono garanzie:

| Prova | Risultato |
| --- | --- |
| Handler asincrono in isolate nuovo, processo separato | 4–7 ms; 14 ms nella sola misura letta con permessi ridotti |
| Controllo completo di 300 route con `$types` propri | circa 960 ms a freddo |
| Modifica di una route su 300 | circa 310 ms |
| Modifica di `state.ts` che rompe tutte le 300 route | circa 640 ms, con tutti gli errori riportati |

Obiettivi per la 1.0 su 2 CPU e 300 route: risposta statica entro 10 ms al 95° percentile, handler semplice entro 50 ms con 20 richieste contemporanee su sessioni diverse, salvataggio entro 2 s. Un isolate per richiesta resta la scelta finché questi obiettivi sono rispettati.

L'editor usa il motore TypeScript di Monaco per i suggerimenti immediati. Fa fede sempre il controllo del server.

## Operatività
- Log JSON su stdout, con identificativo della richiesta e senza body né header.
- `GET :4000/api/health` controlla database, runner e compilatore. Il Gateway non ha un health check: ogni path appartiene agli utenti.
- `mockme backup <file>` crea una copia coerente a server acceso. `mockme restore <file>` richiede il server spento.
- Pulizia di cronologia e sessioni all'avvio e ogni ora.

## Distribuzione
Immagine Docker per amd64 e arm64, utente non root, volume `/data`. Funziona con file system in sola lettura e senza capability. Il volume deve essere un disco locale: SQLite in WAL non funziona bene su file system di rete.

| Variabile | Significato |
| --- | --- |
| `MOCKME_SECRET` | Obbligatoria. Firma delle sessioni |
| `DASHBOARD_URL`, `GATEWAY_URL` | Obbligatorie in produzione |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Facoltative |
| `RUNNER_COUNT` | Predefinito 2 |
| `PROXY_ALLOWED_HOSTS` | Dal milestone 6, vuota |

Il compose di esempio contiene MockMe. La documentazione mostra un reverse proxy con TLS: un frontend in HTTPS non può chiamare un mock in HTTP.

## Strategia di test
| Livello | Cosa copre |
| --- | --- |
| Unit | Matching e conflitti, scelta della variante, generazione dei tipi, header nascosti |
| Contratto handler | Ogni esempio della documentazione compila e risponde come dichiarato |
| Sicurezza del runner | Fughe della prima versione, `constructor`, `__proto__`, cicli, microtask infiniti, promise mai risolte, memoria, rete, file, ambiente |
| Sicurezza del compilatore | Import fuori progetto, `/// <reference>`, percorsi con `..`, tipi che esplodono |
| Integrazione | API e Gateway con SQLite vero su file temporaneo: permessi per ogni ruolo e operazione, changeset, concorrenza, riavvio |
| End-to-end | Playwright sull'immagine Docker: AC-01–AC-14, con una pagina su un'altra origine per il CORS |
| Accessibilità | Controllo automatico sulle schermate principali e percorso completo da tastiera |
| Carico | Obiettivi di prestazione, prima della 1.0 |

Ogni criterio di accettazione ha almeno un test che ne riporta l'ID nel nome.

## Decisioni e alternative
| Decisione | Perché | Alternative e costo |
| --- | --- | --- |
| Un handler decide tutta la risposta | Un solo concetto copre status, header, body e stato | Placeholder `{{nome}}`: più immediati per un singolo valore, ma non scelgono lo status. Le risposte statiche coprono i casi semplici |
| SQLite, istanza singola | Un container e un volume; scritture poche e brevi | Postgres: più istanze, ma un servizio in più per tutti |
| Sessione nel base URL | Il frontend cambia una variabile e basta; nessuna preflight in più | Solo header: richiede codice. Cookie: bloccati facilmente tra siti diversi |
| Prefisso nel path, non sottodominio | Funziona senza DNS e certificati wildcard | Sottodominio: più fedele per cookie e redirect assoluti, arriva con FR-42 |
| Stato in un file TypeScript | Il tipo si ricava dai dati, senza scrivere uno schema | JSON con schema: due cose da tenere allineate |
| Controllo dell'intero progetto a ogni salvataggio | Un file condiviso può rompere altre route; costa meno di un secondo a 300 route | Solo il file modificato: più veloce, ma lascia mock rotti |
| `isolated-vm` in un processo separato | Isolate V8 completi, limiti di CPU e memoria, provato su Node 26 | QuickJS in WebAssembly: isolamento migliore, più lento e con meno compatibilità. È il ripiego. `node:vm` non è una sandbox |
| Ruoli in tabelle proprie | Better Auth si occupa solo dell'identità; i permessi restano semplici da leggere e testare | Plugin organization: meno codice iniziale, ma piega "organizzazione" a significare "progetto" |
| SPA servita dal server | Nessun contenuto da indicizzare, un solo artefatto | SSR: complessità senza vantaggi qui |
| Biome | Non dipende dall'API di TypeScript, cambiata con la 7 | ESLint con `typescript-eslint`: più regole, ma da verificare con TypeScript 7.1 |

## Verifiche del milestone 1
Tutti i punti aperti prima dell'implementazione sono chiusi. Nessun ripiego è servito.

| Punto | Esito |
| --- | --- |
| `isolated-vm`, `better-sqlite3` e `--permission` nell'immagine Docker, amd64 e arm64 | Funzionano su Alpine con i binari già pronti dei due pacchetti, senza compilatore C++. Il runner legge anche `/etc/alpine-release`, che serve a caricare la variante musl. La CI esegue i test dentro il container su macchine native delle due architetture |
| Better Auth con Hono 5 e Drizzle su SQLite | Funziona con l'handler montato su `/api/auth/*` e `@better-auth/drizzle-adapter`: registrazione, accesso, password sbagliata, sessione e uscita (`apps/server/test/auth-stack.test.ts`) |
| Monaco con `$types` virtuali per route | Funziona in Chromium con Monaco 0.56.0: un modello per file sotto `file:///`, `mockme` e `globals.d.ts` come librerie aggiuntive, `setEagerModelSync(true)`. Ogni route ha i propri parametri, e una modifica a `state.ts` si vede subito nelle altre. Monaco contiene TypeScript 5.9.3, il server 7.1.2: in caso di differenze fa fede il server. Prova manuale, il test automatico arriva con l'editor nel milestone 3 |
| Interruzione di un controllo dei tipi troppo lungo con l'API asincrona | Funziona senza ripiego. `close()` chiude lo standard input di `tsc`, che termina anche a metà di un controllo; quello dopo avvia un processo nuovo. Durante un controllo ostile `tsc` ha superato i 600 MB in 4 s: serve un limite di memoria sul container (`docker run --memory`) |
| Riga giusta negli errori attraverso bundle e source map | Funziona con un solo bundle non minimizzato e la sua source map: file, riga e colonna sono quelli originali, anche in un file di `lib/` |

## Blocchi tecnici
Nessuno.

## Fonti
- [API di TypeScript 7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/)
- [isolated-vm](https://github.com/laverdet/isolated-vm)
- [Confronto Mockoon](https://mockoon.com/compare/microcks/), [confronto WireMock](https://docs.wiremock.io/concepts/comparison.md), [Mokapi](https://github.com/marle3003/mokapi)
