# MockMe 2 — Roadmap

## Stato
Pronta per il milestone 1. Nessun lavoro della versione 2 è iniziato.

Prima della release 1.0 va scelta la licenza, vedi [product-spec](product-spec.md#decisioni-di-prodotto-aperte).

La roadmap della prima versione, completata, si legge con `git show 790f76b:docs/roadmap.md`. Il diario resta in [progress](progress.md).

## Dipendenze
```
1 Prova tecnica → 2 Prima versione usabile → 3 TypeScript e stato → 4 Uso quotidiano → 5 OpenAPI e 1.0
                                                                                          ├→ 6 API vera e rete
                                                                                          └→ 7 Team, CLI e Git
```
I milestone 6 e 7 sono indipendenti tra loro. Ogni milestone si chiude con qualcosa che si può usare o provare, e ognuno va diviso in più PR.

## Milestone 1 — Un handler tipizzato risponde da una sandbox separata

### Obiettivo
Togliere i rischi tecnici prima di costruire interfaccia e database.

### Attività
1. Creare `packages/sdk`, `packages/runner` e `apps/server` con Biome, Vitest e TypeScript 7.1, accanto ai pacchetti attuali.
2. Definire `MockContext`, `reply`, `defineState` e il messaggio IPC versionato.
3. Realizzare il runner con isolate nuovo, limiti, ambiente vuoto e `--permission`, e il pool che lo sorveglia.
4. Realizzare il compilatore: albero virtuale, `$types`, controllo, bundle, source map.
5. Collegare un Gateway minimo a un progetto letto da una cartella di esempio.
6. Costruire l'immagine Docker e provare lì i moduli nativi, amd64 e arm64.
7. Chiudere tutti i punti in [Da verificare](technical-spec.md#da-verificare-nel-milestone-1), aggiornando la specifica con l'esito.
8. Aggiungere la CI: lint, tipi, test, build dell'immagine.

### Aree
`packages/sdk`, `packages/runner`, `apps/server/src/{compiler,gateway}`, `Dockerfile`, `.github/workflows`.

### Verifica
- Test di sicurezza del runner e del compilatore, anche dentro il container.
- L'esempio di login risponde 200 e 401 (AC-04).
- `body.emial` è rifiutato con file e riga (AC-05, lato server).
- Dopo ciclo infinito e memoria esaurita la richiesta successiva funziona (AC-07).

### Completato quando
L'immagine risponde con l'handler di esempio, i test passano e nessun punto resta "da verificare".

### Dipende da
Niente.

## Milestone 2 — Un team può usare mock statici

### Obiettivo
Sostituire la prima versione per l'uso di base, con progetti separati e un login vero.

### Attività
1. Schema SQLite, migrazioni e copia automatica prima di applicarle.
2. Better Auth: link di configurazione, inviti, password, OIDC, reimpostazione.
3. Progetti, membri e controllo dei permessi in un solo punto dell'API.
4. Changeset per route e varianti statiche, con versioni attese e conflitti.
5. Gateway: prefisso progetto, matching, CORS, preflight, HEAD, limiti, errori.
6. Separazione dei cookie e controllo degli hostname.
7. Dashboard: accesso, progetti, elenco con filtri, editor statico, membri. Stati vuoti, caricamento, errore e permesso negato inclusi. Testi pronti per due lingue.
8. Compose di esempio, `mockme backup` e `restore`, README nuovo.
9. Rimuovere `packages/{api,web,shared}` e il Postgres del compose.

### Aree
`apps/server/src/{auth,db,management,gateway}`, `apps/dashboard`, `packages/contracts`, `docker-compose.yml`, `README.md`.

### Verifica
- AC-01, AC-02, AC-03 e AC-14 per le route statiche.
- Prova dei permessi per ogni ruolo e ogni operazione.
- Un handler di prova non vede mai il cookie della dashboard.
- Backup a server acceso, ripristino su un volume vuoto, stesse risposte.

### Completato quando
Una persona mai vista prima installa MockMe dal README e collega un frontend. FR-01–FR-13 sono coperti.

### Dipende da
Milestone 1.

## Milestone 3 — I mock hanno logica e memoria

### Obiettivo
Portare il cuore del prodotto nella dashboard.

### Attività
1. Varianti TypeScript nei changeset e "Converti in TypeScript".
2. Editor Monaco con `$types`, file condivisi, errori del server e recupero del testo non salvato.
3. Salvataggio di più file insieme, elenco delle route rotte, confronto dei conflitti.
4. `state.ts`, stato persistente e coda per sessione.
5. Sessioni da base URL e header, limiti, scadenza, ripristino da dashboard e via HTTP.
6. Tester con log e differenze di stato, senza salvare di norma.
7. Form multipart con metadati dei file.

### Aree
`apps/server/src/{compiler,state,gateway}`, `apps/dashboard`, `packages/sdk`.

### Verifica
- AC-04, AC-05 e AC-06 dalla dashboard; AC-08; AC-14 per il codice.
- Parti di AC-09 e AC-10 su isolamento, riavvio e ripristino.
- Modifiche contemporanee a due file, valide da sole e incompatibili insieme: solo una passa.

### Completato quando
Un frontend completa registrazione, login e un CRUD contro MockMe, con due sessioni isolate. FR-14–FR-20, FR-22–FR-26 e FR-29 sono coperti.

### Dipende da
Milestone 2.

## Milestone 4 — MockMe è comodo tutti i giorni

### Obiettivo
Cambiare situazione in un clic e capire subito cosa è successo.

### Attività
1. Più varianti per route, scenari, scelta per sessione, endpoint HTTP dello scenario.
2. Cronologia con header nascosti, conservazione limitata e aggiornamento in tempo reale.
3. "Apri nel tester" e "Crea questa route" dalla cronologia.
4. Dati finti con seme fisso. Misurare prima il peso di Faker nell'isolate; se supera gli obiettivi di prestazione, offrire un insieme ridotto.
5. Guida per Playwright e per i framework frontend più comuni.

### Aree
`apps/server/src/{gateway,history,scenarios}`, `apps/dashboard`, `packages/sdk`, `docs/`.

### Verifica
- AC-09 e AC-10 completi, AC-11.
- Il token usato nel test non si trova nel file del database.
- 600 richieste lasciano 500 righe.
- Stesso seme, stessi dati.

### Completato quando
FR-21, FR-27, FR-28, FR-30 e FR-31 sono coperti.

### Dipende da
Milestone 3.

## Milestone 5 — OpenAPI e versione 1.0

### Obiettivo
Partire da un'API già descritta e pubblicare una versione affidabile.

### Attività
1. Importazione OpenAPI 3.0 e 3.1 con anteprima e motivi per ciò che non è supportato. Riferimenti esterni non scaricati.
2. Tipi del body e risposte da esempi e schemi.
3. Reimportazione che conserva le varianti modificate a mano.
4. Esportazione e importazione del progetto come archivio, con controllo di percorsi e dimensioni.
5. Prova di carico, controllo di accessibilità, revisione di sicurezza completa.
6. Testi in inglese e italiano, documentazione pubblica, guida a TLS e aggiornamenti.
7. Licenza, `CONTRIBUTING`, `SECURITY`, changelog, immagini pubblicate per versione.

### Aree
`apps/server/src/import`, `packages/contracts`, `docs/`, file di progetto nella radice.

### Verifica
- AC-12 e AC-13; tutti gli AC sull'immagine candidata.
- Obiettivi di prestazione rispettati, risultati annotati nella specifica.
- Aggiornamento dalla versione del milestone 4 senza perdere dati.

### Completato quando
FR-32 e FR-33 sono coperti, la verifica finale passa e Bianca approva la pubblicazione.

### Dipende da
Milestone 4 e scelta della licenza.

## Milestone 6 — API vera e rete imperfetta

### Obiettivo
Usare MockMe anche quando l'API vera esiste a metà.

### Attività
1. Proxy per le route mancanti, con elenco di host dell'admin e controllo di DNS e redirect.
2. Registrazione avviata a mano, revisione, nascondimento dei segreti, conversione in varianti.
3. Ritardi variabili ed errori casuali per sessione, con seme fisso.
4. Webhook dopo la risposta, con elenco di host, scadenza ed esito in cronologia.

### Aree
`apps/server/src/{proxy,webhooks,gateway}`, `apps/dashboard`.

### Verifica
- Host non autorizzato, indirizzo privato dopo DNS e redirect verso un altro host sono bloccati.
- Una route esistente vince sempre sul proxy.
- Una registrazione non contiene i token inviati.
- Con lo stesso seme gli errori casuali si ripetono uguali.

### Completato quando
FR-34–FR-37 sono coperti e con elenco vuoto non parte nessuna chiamata esterna.

### Dipende da
Milestone 5.

## Milestone 7 — Lavoro di team, CLI e Git

### Obiettivo
Rendere i mock revisionabili come il resto del codice.

### Attività
1. Versioni a ogni salvataggio, confronto e ripristino come nuovo changeset.
2. Registro delle azioni di gestione, senza segreti né contenuto dei body.
3. Token personali con progetti, permessi e scadenza.
4. CLI con `login`, `pull`, `check` e `push`, sullo stesso albero di file dell'editor.
5. Esempio di CI che controlla i tipi e carica i mock.
6. Sottodomini facoltativi per progetto.

### Aree
`packages/cli`, `apps/server/src/{management,auth,gateway}`, `apps/dashboard`.

### Verifica
- `pull` seguito da `push` senza modifiche non crea versioni.
- `push` su una versione superata è rifiutato con le differenze.
- Un token limitato a un progetto non vede gli altri; revocato, smette subito di funzionare.
- Ogni azione di gestione produce una riga nel registro.

### Completato quando
FR-38–FR-42 sono coperti.

### Dipende da
Milestone 5.

## Verifica finale della 1.0
Sull'immagine pubblicabile, da un volume vuoto:
1. Installazione dal README, primo account, invito di un editor e di un viewer.
2. Importazione di un OpenAPI e aggiunta di un login in TypeScript.
3. Frontend su un'altra origine che esegue login e CRUD.
4. Due sessioni con scenari diversi, senza interferenze.
5. Handler bloccato di proposito mentre le altre sessioni continuano a rispondere.
6. Riavvio, backup, ripristino altrove, stesse risposte.
7. AC-01–AC-14 verdi nella CI.

## Rimandato
Da valutare dopo il milestone 7, in base a chi lo chiede:
- GraphQL, WebSocket e SSE nei mock.
- Server MCP per creare mock da un agente.
- Contenuto dei file caricati e risposte binarie.
- Modifica contemporanea dello stesso file in tempo reale.
- Runner in un container separato come configurazione ufficiale.
- Postgres e più istanze.
