# MockMe 2 — Specifica di prodotto

## Status
Pianificazione completa. Il primo milestone può partire; resta da scegliere la licenza prima della 1.0 (vedi [Decisioni aperte](#decisioni-di-prodotto-aperte)).

Sostituisce la specifica della prima versione, che si legge ancora con `git show 790f76b:docs/product-spec.md`. I numeri `FR` ripartono da capo: quelli citati in `progress.md` si riferiscono alla versione vecchia.

## Problema
Chi sviluppa un frontend lavora spesso contro un'API che non c'è ancora, è incompleta, o non si riesce a portare nello stato che serve (errore, lista vuota, utente bloccato).

I mock statici si preparano in fretta ma non reagiscono alla richiesta. Gli strumenti che simulano comportamenti lo fanno per lo più con condizioni da compilare in un modulo o con template dentro il JSON, scomodi appena la logica cresce e senza controllo dei tipi.

La prima versione di MockMe ha lo stesso limite. Una rule TypeScript calcola solo pezzi del body tramite `{{nome}}`: non può scegliere lo status, quindi un login non può rispondere 200 o 401 a seconda della password. Mancano inoltre progetti separati, uno stato che duri tra due richieste e il CORS sulle porte dei mock.

## Risultato atteso
Un team installa MockMe sul proprio server con un container. Un frontend cambia solo il base URL e parla con un'API finta che si comporta come quella vera. Chi scrive un mock lo fa in TypeScript con autocompletamento, e un errore di tipo si vede prima di salvare. Due persone usano lo stesso server senza rovinarsi i dati.

Self-hosting, login e ruoli li offrono già altri, per esempio [Mockoon Pro](https://mockoon.com/pricing/). MockMe si distingue per tre cose insieme: **handler TypeScript tipizzati**, **sessioni isolate** e **codice aperto**.

## Utenti e attori
| Attore | Cosa fa | Login |
| --- | --- | --- |
| Admin dell'istanza | Installa, invita, crea progetti, configura l'accesso | Sì |
| Owner del progetto | Gestisce membri e impostazioni del progetto | Sì |
| Editor | Crea e modifica route, codice e scenari | Sì |
| Viewer | Consulta il progetto e la cronologia, usa le sessioni | Sì |
| Frontend, test automatico, app mobile | Chiama i mock via HTTP | **No** |

## Concetti
- **Progetto**: un'API finta con il suo indirizzo, le sue route e il suo stato.
- **Route**: metodo e path, per esempio `GET /ordini/:id`.
- **Variante**: uno dei modi in cui una route può rispondere, statico o in TypeScript. Ogni route ne ha almeno una.
- **Handler**: la funzione TypeScript di una variante. Decide l'intera risposta.
- **Stato**: i dati del progetto che gli handler leggono e modificano.
- **Scenario**: una scelta di varianti con un nome, per esempio "pagamento rifiutato".
- **Sessione**: una copia di stato e scenario riservata a chi la usa.

## Ambito
La **1.0** comprende FR-01–FR-33. FR-34–FR-42 arrivano dopo e sono già ordinati nella [roadmap](roadmap.md).

## Fuori ambito
- gRPC, Kafka, SOAP e altri protocolli non HTTP.
- Test di carico e contract testing.
- Servizio cloud gestito, fatturazione, più organizzazioni nella stessa istanza.
- Più istanze di MockMe sullo stesso database.
- Pacchetti npm qualsiasi dentro gli handler.
- Migrazione dei dati dalla prima versione.
- Protezione dei mock con login o chiave: chi raggiunge la porta può chiamarli.

## Flussi

### Prima installazione
1. L'admin avvia il container. Nei log compare un link monouso di configurazione.
2. Apre il link, crea il proprio account, crea il primo progetto.
3. Vede il base URL del progetto e una route di esempio già funzionante.

Senza quel link nessuno può creare il primo account. Dopo l'uso il link non vale più. Se l'admin lo perde, un riavvio ne genera un altro finché non esiste un account.

### Creare una risposta statica
1. L'editor sceglie metodo e path, poi status, header, body e ritardo.
2. Salva. La route risponde subito, senza riavvii.

Se metodo e path si sovrappongono a una route esistente, il salvataggio si ferma e indica quale. Se il body dichiarato JSON non è valido, l'errore indica la riga.

### Rendere dinamica una route
1. L'editor preme "Converti in TypeScript". La risposta statica diventa un handler equivalente.
2. Modifica il codice con autocompletamento su `body`, `params`, `query`, `headers` e `state`.
3. Prova la richiesta dal pannello accanto e vede risposta, log e modifiche allo stato.
4. Salva.

```ts
import { mock } from "./$types"

export default mock<{ email: string }>(({ body, state, reply }) => {
  const user = state.users.find((u) => u.email === body.email)
  if (!user) return reply(401, { error: "Credenziali errate" })
  return reply(200, { user }, { delay: 300 })
})
```

Un errore di tipo blocca il salvataggio e resta segnato nell'editor. La versione attiva continua a rispondere e il testo non salvato sopravvive a un ricaricamento della pagina. Se una modifica a un file condiviso rompe altre route, compare l'elenco, e si possono correggere e salvare tutti i file insieme.

Se qualcun altro ha salvato nel frattempo, MockMe mostra le due versioni e non sovrascrive niente da solo.

### Collegare un frontend
1. Lo sviluppatore copia il base URL del progetto, per esempio `https://mock.example.com/pizzeria`.
2. Per non condividere i dati con i colleghi aggiunge una sessione: `https://mock.example.com/pizzeria~anna`.
3. Lo mette nella variabile d'ambiente del frontend. Il codice non cambia.

La sessione nasce alla prima richiesta, con lo stato iniziale e lo scenario predefinito. Senza `~nome` si usa la sessione comune.

### Provare un caso di errore
1. Dalla dashboard si sceglie la sessione e si attiva lo scenario "pagamento rifiutato", oppure si cambia la variante di una sola route.
2. Il frontend riceve subito le nuove risposte. Le altre sessioni non cambiano.
3. "Ripristina" riporta la sessione allo stato iniziale.

Un test automatico fa le stesse due operazioni via HTTP, senza login, solo sulle sessioni con nome.

### Capire perché una risposta è sbagliata
1. Nella cronologia si apre la richiesta, che compare in tempo reale.
2. Si vedono route e variante scelte, richiesta, risposta, log dell'handler, durata ed eventuale errore con riga del codice.
3. Con un clic la richiesta si riapre nel tester.

Una richiesta senza route restituisce 404 con le route più simili e da lì si crea quella mancante.

### Importare un'API
1. L'editor carica un file OpenAPI o ne indica il contenuto.
2. MockMe mostra un'anteprima: route nuove, già presenti, non supportate e perché.
3. L'editor conferma. Le route si creano tutte insieme o nessuna.

Reimportare non tocca le varianti modificate a mano.

## Requisiti funzionali

### Accesso e progetti
- **FR-01** Il primo account si crea solo con il link monouso di configurazione.
- **FR-02** La registrazione libera è disattivata. Si entra con un link d'invito, che si copia e si manda come si preferisce: il server di posta non è necessario.
- **FR-03** Si accede con email e password o, se configurato, con un provider OpenID Connect. Un admin può generare un link per reimpostare la password.
- **FR-04** Ogni progetto ha membri con ruolo owner, editor o viewer. I permessi sono applicati dal server, non solo nascosti nell'interfaccia. Chi non è membro non scopre che il progetto esiste.
- **FR-05** Ogni progetto ha un identificativo unico usato nel base URL. Cambiarlo avvisa che i frontend collegati smetteranno di funzionare.

### Route e risposte
- **FR-06** Una route ha metodo, path con parametri, nome, gruppo, tag e stato acceso/spento. Metodi: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS.
- **FR-07** Una variante statica definisce status, header, body JSON o testo e ritardo senza scrivere codice.
- **FR-08** Un segmento fisso vince su un parametro. Due route attive che si sovrappongono allo stesso livello sono rifiutate.
- **FR-09** Una modifica salvata vale dalla richiesta successiva.
- **FR-10** I browser possono chiamare i mock da qualunque origine, credenziali comprese. La preflight ha risposta automatica, salvo che esista una route OPTIONS esplicita.
- **FR-11** GET risponde anche a HEAD, senza body, salvo che esista una route HEAD esplicita.
- **FR-12** Route assente, handler fallito, tempo scaduto e limite superato danno errori JSON riconoscibili come errori di MockMe e distinti da quelli simulati.
- **FR-13** Le route si cercano e filtrano per testo, metodo, gruppo, tag e stato.

### TypeScript
- **FR-14** Un handler decide status, header, body e ritardo dell'intera risposta.
- **FR-15** `params` è tipizzato dal path e `state` dallo stato iniziale. `body` prende il tipo dichiarato nell'handler o quello importato da OpenAPI, e senza dichiarazione è `unknown`.
- **FR-16** L'editor completa e segnala errori. Il server ripete il controllo e rifiuta il codice con errori di tipo.
- **FR-17** Gli handler possono importare file TypeScript condivisi dello stesso progetto.
- **FR-18** Più file si salvano insieme: o tutti o nessuno.
- **FR-19** Gli handler non hanno rete, file, processi o variabili d'ambiente. Tempo e memoria sono limitati.
- **FR-20** Un handler che si blocca o esaurisce la memoria fa fallire la propria richiesta, non il server.
- **FR-21** Sono disponibili funzioni per identificativi, numeri casuali e dati finti, con seme fisso opzionale per avere risultati ripetibili.

### Stato, sessioni e scenari
- **FR-22** Lo stato iniziale è un file TypeScript del progetto. Lo stato corrente sopravvive ai riavvii.
- **FR-23** Se un handler fallisce, le sue modifiche allo stato si perdono per intero. Due richieste insieme nella stessa sessione non si sovrascrivono.
- **FR-24** Una sessione si sceglie nel base URL (`progetto~sessione`) o con l'header `x-mockme-session`. Se ci sono entrambi vince il base URL.
- **FR-25** Una sessione si ripristina dalla dashboard. Se ha un nome, anche via HTTP.
- **FR-26** Le sessioni con nome inutilizzate da 7 giorni si eliminano.
- **FR-27** Una route può avere più varianti e uno scenario sceglie quale usare per ciascuna. Le route non citate usano la predefinita.
- **FR-28** Ogni sessione ha il proprio scenario attivo e può cambiare la variante di una singola route.

### Uso quotidiano
- **FR-29** Il tester esegue una richiesta con lo stesso percorso usato dai mock veri e, di norma, non salva le modifiche allo stato.
- **FR-30** La cronologia mostra in tempo reale le ultime 500 richieste del progetto, per al massimo 24 ore, con filtri per sessione, route ed esito.
- **FR-31** Nella cronologia i valori di `Authorization`, `Cookie`, `Set-Cookie` e degli header scelti dal progetto sono nascosti prima del salvataggio.
- **FR-32** Si importano documenti OpenAPI 3.0 e 3.1, JSON o YAML, con anteprima. Le risposte nascono dagli esempi o, se mancano, dagli schemi.
- **FR-33** Un progetto si esporta e si importa come archivio di file leggibili.

### Dopo la 1.0
- **FR-34** Una richiesta senza route può essere inoltrata a un'API vera, solo verso host autorizzati dall'admin.
- **FR-35** Le risposte inoltrate si possono registrare e trasformare in varianti statiche, dopo revisione.
- **FR-36** Si possono simulare ritardi variabili ed errori casuali per sessione.
- **FR-37** Il richiedente può ricevere una seconda chiamata dopo la risposta (webhook), solo verso host autorizzati.
- **FR-38** Ogni salvataggio crea una versione. Si confrontano e si ripristinano.
- **FR-39** Le azioni di gestione finiscono in un registro consultabile dall'admin.
- **FR-40** Una CLI scarica e carica un progetto come cartella di file TypeScript, con controllo dei tipi in locale.
- **FR-41** Token personali revocabili e limitati per progetto permettono di usare la CLI nella CI.
- **FR-42** Un progetto può avere un sottodominio invece di un prefisso nel path.

## Vincoli
- Installabile con un solo container e un solo volume, senza servizi esterni obbligatori.
- Nessuna telemetria e nessuna chiamata verso l'esterno non configurata.
- Dashboard e mock devono stare su **hostname diversi** in produzione: i cookie non distinguono le porte.
- Dashboard usabile da tastiera, con contrasto WCAG AA e informazioni mai affidate solo al colore.
- L'interfaccia ricorda ovunque serva che i mock sono pubblici per chi raggiunge il server: solo dati finti.

## Assunzioni
- **A-01** Gli editor sono persone del team, non sconosciuti. La sandbox contiene errori e abusi, ma MockMe non nasce come servizio pubblico aperto a chiunque.
- **A-02** Un'istanza serve decine di persone e fino a circa 300 route per progetto. Si verifica con la prova di carico del milestone 5.
- **A-03** Interfaccia in inglese e italiano fin dalla 1.0, documentazione pubblica in inglese. Da correggere prima del milestone 2 se non va bene.

## Criteri di accettazione
| ID | Risultato osservabile | Requisiti |
| --- | --- | --- |
| AC-01 | Da un server con Docker si arriva a una route che risponde seguendo solo il README, senza altri servizi | FR-01, 05, 07 |
| AC-02 | Un viewer che chiama direttamente l'API di modifica riceve 403. Un estraneo al progetto riceve 404 | FR-02–04 |
| AC-03 | Una pagina su un'altra origine esegue un POST JSON con credenziali verso un mock, preflight compresa | FR-10 |
| AC-04 | Lo stesso handler di login risponde 200 o 401 in base al body | FR-14, 15 |
| AC-05 | `body.emial` è segnato nell'editor e, inviato direttamente all'API, è rifiutato con file e riga | FR-15, 16 |
| AC-06 | Una modifica allo stato che rompe tre route le elenca; correggendole insieme il salvataggio riesce | FR-17, 18 |
| AC-07 | Un ciclo infinito e un esaurimento di memoria danno errore nella loro richiesta e la successiva riceve risposta | FR-19, 20 |
| AC-08 | 50 incrementi contemporanei nella stessa sessione portano il contatore esattamente a 50 | FR-23 |
| AC-09 | Due sessioni creano dati e attivano scenari diversi senza influenzarsi. Dopo un riavvio sono ancora come prima | FR-22, 24, 27, 28 |
| AC-10 | Un test Playwright ripristina la propria sessione e sceglie uno scenario senza login. Sulla sessione comune la stessa chiamata è rifiutata | FR-25 |
| AC-11 | Una richiesta fallita mostra in cronologia la riga del codice originale, e un token inviato non compare nel database | FR-30, 31 |
| AC-12 | Un OpenAPI di esempio diventa un progetto funzionante. Reimportarlo conserva una variante modificata a mano | FR-32 |
| AC-13 | Esportare un progetto e importarlo altrove produce le stesse risposte | FR-33 |
| AC-14 | Due editor salvano lo stesso file: il secondo vede il conflitto e nessuna modifica si perde | FR-18 |

I requisiti dopo la 1.0 hanno i criteri nel rispettivo milestone.

## Decisioni di prodotto aperte
**Quale licenza?** Da scegliere prima della 1.0. MIT o Apache-2.0 favoriscono l'adozione. AGPL-3.0 chiede a chi offre in rete una versione modificata di condividerne il codice.

Già deciso: il codice della prima versione è di Bianca e si può riusare (23 dicembre 2026).
