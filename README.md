# MockMe

Piattaforma per definire e servire Mock Route HTTP configurabili, con supporto a comportamento dinamico via Dynamic Rules TypeScript sandboxed. Vedi `docs/product-spec.md`, `docs/technical-spec.md` e `docs/roadmap.md` per il contesto completo di prodotto e architettura.

## Stato

Milestone 1 (scaffold monorepo e tooling): repository eseguibile con health check su Management API e Mock Gateway. Nessuna logica applicativa ancora implementata (arriva nei milestone successivi, vedi `docs/roadmap.md`).

## Prerequisiti

- Node.js 26.8.1 (vedi campo `engines` in `package.json`)
- pnpm 11.25.0
- Docker + Docker Compose (per Postgres)

## Setup

```bash
pnpm install
cp packages/api/.env.example packages/api/.env
docker compose up -d
```

## Comandi

| Comando | Descrizione |
| --- | --- |
| `pnpm dev` | Avvia Management API, Mock Gateway (`packages/api`) e il dev server di `packages/web` in parallelo |
| `pnpm build` | Build di tutti i package |
| `pnpm test` | Esegue i test (Vitest) di tutti i package |
| `pnpm lint` | Lint (ESLint) su tutto il repo |
| `pnpm format` | Format (Prettier) su tutto il repo |

## Porte

| Servizio | Porta di default | Env override |
| --- | --- | --- |
| Management API (`/api/*`, Control Plane) | `4000` | `PORT_MANAGEMENT` |
| Mock Gateway (root path, Runtime Plane) | `4001` | `PORT_GATEWAY` |
| Web (Vite dev server) | `5173` | — |
| Postgres | `5432` | — |

Verifica rapida dopo `pnpm dev`:

```bash
curl -i http://localhost:4000/health
curl -i http://localhost:4001/health
```

Entrambe devono rispondere `200 {"status":"ok"}`.

## Struttura

```
packages/
  api/      # Hono su Node.js: Management API (Control Plane) + Mock Gateway (Runtime Plane)
  web/      # Vite + React + TypeScript: dashboard
  shared/   # Zod schemas e tipo del contesto delle Dynamic Rules (popolato dal Milestone 2 in poi)
```
