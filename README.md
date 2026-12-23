# MockMe

Un server di mock HTTP con la sua dashboard. Definisci le route, scegli status, header e body, e quando il JSON fisso non basta ci infili una funzione TypeScript che gira in sandbox.

![Elenco delle mock route di una pizzeria inventata, con metodo, path, status, gruppo, tag e stato](docs/images/route.webp)

La dashboard è HTML nudo, senza un filo di CSS. Funziona tutto, ma non vincerà premi.

## Cosa ci fai

Le route hanno un metodo (GET, POST, PUT, PATCH, DELETE), un path anche con parametri tipo `/ordini/:id` e una risposta. Le puoi raggruppare, taggare, cercare e spegnere. Per lo stesso metodo e path ne può essere accesa una sola, le altre restano lì spente come varianti. Se due persone modificano la stessa route, la seconda che salva riceve un conflitto invece di sovrascrivere in silenzio.

Nel body puoi scrivere `{{nomeRegola}}`. Il Gateway esegue la Dynamic Rule con quel nome e mette il risultato al posto del segnaposto. Se il segnaposto è l'intero valore, il tipo si conserva (un numero resta un numero, un oggetto resta un oggetto).

Una rule è il corpo di una funzione che riceve `request` e `timestamp`:

![Editor Monaco con la rule attesaForno e l'autocompletamento delle proprietà di request](docs/images/rule.webp)

Le righe rosse sotto `return` sono l'editor che non sa di trovarsi dentro una funzione. Il server la salva senza fare storie.

Le rule girano in [isolated-vm](https://github.com/laverdet/isolated-vm), di default con 150 ms e 32 MB a disposizione.

Ogni route salvata si prova dalla scheda Test, con parametri, query, header e body, senza passare da curl:

![Il tester: si compilano id e query, si esegue e compare la risposta con le rule eseguite](docs/images/tester.webp)

## Avviarlo

Servono Node.js 26.8.1 o successivo, pnpm 11.25.0 e Docker.

```bash
pnpm install
cp packages/api/.env.example packages/api/.env
```

Prima di andare avanti, nel `.env` cambia la porta di `DATABASE_URL` da `5432` a `5433`: il Postgres di `docker-compose.yml` è pubblicato lì e il file di esempio non se n'è accorto.

```bash
docker compose up -d
pnpm --filter @mockme/shared build
pnpm --filter @mockme/api db:migrate
pnpm --filter @mockme/api run seed
pnpm --filter @mockme/api run create-user -- --email=<la tua> --password=<una password> --name="<nome>"
pnpm dev
```

Non c'è registrazione, gli utenti si creano solo da riga di comando.

| Cosa | Porta | Per cambiarla |
| --- | --- | --- |
| Dashboard | 5173 | |
| Management API (`/api/*`) | 4000 | `PORT_MANAGEMENT` |
| Mock Gateway, dove rispondono le tue route | 4001 | `PORT_GATEWAY` |

Con una route `GET /ordini/:id` accesa:

```bash
curl -i http://localhost:4001/ordini/128
```

Per sapere se il server è vivo c'è `http://localhost:4000/api/health`. Il Gateway non ha un health check suo, perché ogni path lì è tuo, `/health` compreso.

## Lavorarci

`pnpm build`, `pnpm test`, `pnpm lint` e `pnpm format` dalla radice. I test dell'API leggono `DATABASE_URL` dall'ambiente e, se manca, cercano Postgres sulla 5432: con il compose del repo va impostata alla 5433.

```
packages/
  api/      Hono su Node.js, Management API e Mock Gateway
  web/      Vite, React e Monaco
  shared/   schemi Zod e tipi del contesto delle rule
```

Questo README descrive la versione attuale. La riprogettazione di MockMe 2, non ancora iniziata, è in [product-spec](docs/product-spec.md), [technical-spec](docs/technical-spec.md) e [roadmap](docs/roadmap.md). Come è nata la versione attuale è nel [diario dei lavori](docs/progress.md).
