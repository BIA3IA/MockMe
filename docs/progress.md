# MockMe — Progress Tracker

Questo file è la fonte di verità per riprendere il lavoro autonomamente (dopo un reset di usage, un riavvio di sessione, o un cambio di agente). Va aggiornato ad ogni milestone completato o interrotto, PRIMA di fermarsi.

## Come riprendere
1. Leggi questo file per capire l'ultimo stato noto.
2. Leggi `docs/roadmap.md` per i dettagli del milestone in corso/successivo.
3. Esegui `git log --oneline` e `git status` per confrontare lo stato reale del repo con quanto dichiarato qui (il repo è sempre la fonte di verità in caso di discrepanza).
4. Riprendi dal primo task non spuntato del milestone "In corso"; se nessun milestone è "In corso", inizia il prossimo "Non iniziato" in ordine di dipendenza (vedi roadmap).

## Policy di delega e modelli
- Orchestratore: Claude Sonnet 5 (questa sessione), non implementa direttamente le feature — delega a sub-agenti e verifica.
- Haiku 4.5: task meccanici a bassa ambiguità (config boilerplate, CRUD ripetitivo una volta stabilito il pattern, scaffolding di test ovvi).
- Sonnet 5 (default): la maggior parte dei milestone applicativi.
- Opus 5: codice security-critical o con invarianti sottili da preservare (sandbox delle Dynamic Rules, rebuild-and-swap del router, concorrenza ottimistica, risoluzione placeholder) e come reviewer adversariale (`find-bugs`) prima di chiudere un milestone rischioso.
- Codex CLI (`codex exec`, quota separata da Claude): usato per una seconda opinione indipendente (`codex exec review`) sui milestone security-critical, non per l'implementazione primaria.

## Gestione usage
- Nessun tool disponibile riporta la percentuale di usage esatta di questa sessione o di Codex.
- Se un tool call fallisce per limite di usage/quota (Claude o Codex), l'agente in corso deve: interrompere il task corrente in un punto sicuro (senza commit parziali/rotti), aggiornare questo file con lo stato esatto, ed emettere/segnalare la necessità di una ripresa successiva (via CronCreate se la sessione può auto-risvegliarsi, altrimenti lasciando lo stato pronto per l'utente o una nuova sessione).
- Ogni milestone deve essere commesso solo dopo verifica (test/build), mai a metà.

## Stato milestone (vedi docs/roadmap.md per dettagli)
- [x] M1 — Scaffold monorepo e tooling — **Implementato e verificato, in attesa di commit**
- [ ] M2 — Autenticazione e modello dati di base
- [ ] M3 — CRUD Mock Route statiche e Gateway happy path
- [ ] M4 — Group, Tag, ricerca e filtri, enable/disable
- [ ] M5 — Concorrenza ottimistica
- [ ] M6 — Motore di esecuzione sandboxed delle Dynamic Rules
- [ ] M7 — Risoluzione placeholder nel Gateway
- [ ] M8 — Route Editor completo (tabs + Monaco)
- [ ] M9 — Tester integrato

## Log
- 2026-09-05: Repo inizializzato (locale, nessun remote/push). Commit iniziale con i 3 documenti di pianificazione. Avvio M1.
- 2026-09-05: M1 implementato (monorepo pnpm workspaces con `packages/api`, `packages/web`, `packages/shared`; Hono su Node.js con Management API e Mock Gateway su porte separate, entrambe con `GET /health`; Drizzle predisposto con schema vuoto; Vite+React+TS per `web`; ESLint flat config + Prettier; Vitest in `api`/`web`; `docker-compose.yml` con Postgres). Verificato: `pnpm install`, `pnpm -r build`, `pnpm -r lint`, `pnpm -r test` tutti puliti; health check `200 {"status":"ok"}` confermato via curl su entrambe le porte sia in `tsx watch` (dev) sia sul build compilato (`node dist/index.js`). Non verificato in questa sessione: avvio effettivo del container `postgres` (permessi docker non disponibili nell'ambiente di esecuzione dell'agente; `docker compose config` valida comunque la sintassi del file). Working tree non commesso, lasciato per revisione/commit dell'orchestratore.
