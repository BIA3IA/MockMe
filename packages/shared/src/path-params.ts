/**
 * Path parameter dichiarati nel path di una Mock Route (`/users/:id`, FR-04).
 *
 * Vive in `shared` — e non accanto al Tester server-side — perché ha tre
 * consumatori che devono restare allineati **per costruzione** (Milestone 9):
 * 1. `packages/api/src/runtime/route-tester.ts`, che rifiuta un test in cui
 *    manca il valore di un parametro dichiarato;
 * 2. lo stesso modulo, per costruire il path concreto della richiesta
 *    simulata (`substitutePathParams`);
 * 3. il tab "Test" del Route Editor, che genera un campo di input per ciascun
 *    parametro rilevato.
 * Due implementazioni separate potrebbero divergere e produrre esattamente il
 * caso peggiore: una UI che non chiede un valore che il server pretende, o un
 * valore sostituito in un punto diverso da quello che Hono userà davvero per
 * il matching.
 *
 * **Il pattern qui sotto replica la sintassi di Hono per il *nome***
 * (`hono/dist/router/reg-exp-router/node.js`,
 * `token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/)`), non un'approssimazione
 * "identifier-like": Hono accetta come nome di parametro *qualunque* sequenza
 * di caratteri diversi da `{`/`}` fino alla fine del segmento — un path
 * salvato come `/users/:user-id` è valido e Hono espone il parametro come
 * `"user-id"`, **non** come `"user"`. Un regex più stretto (es.
 * `[A-Za-z0-9_]+`) troncherebbe il nome al trattino, chiedendo/sostituendo il
 * parametro sbagliato — bug reale rilevato da `codex exec review` su questa
 * stessa milestone.
 *
 * **Non replicato deliberatamente**: le due estensioni di Hono oltre FR-04 —
 * un pattern di matching `{regex}` (che può contenere `/`) e il marcatore di
 * parametro opzionale finale `?` — perché `mockRoutePathSchema` (Zod,
 * `schemas/mock-routes.ts`) le rifiuta già al salvataggio; vedi il commento
 * lì per il perché. Questo modulo può quindi assumere che un path arrivato
 * fin qui non le contenga.
 */
const PARAM_SEGMENT_PATTERN = /^:([^{}]+)$/;

/**
 * Nomi dei parametri, nell'ordine in cui compaiono e senza ripetizioni (uno
 * stesso nome usato due volte nel path resta un solo valore da chiedere).
 */
export function extractPathParamNames(path: string): string[] {
  const names: string[] = [];
  for (const segment of path.split("/")) {
    const match = PARAM_SEGMENT_PATTERN.exec(segment);
    if (match && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/**
 * Lettura sicura di un valore di path parameter fornito dall'utente: un nome
 * di parametro può essere `constructor`, `toString` o `__proto__` (path
 * valido, es. `/users/:constructor`) e un accesso diretto (`params[name]`) su
 * un record ordinario restituirebbe la proprietà *ereditata* da
 * `Object.prototype` invece di `undefined` quando l'utente non ha ancora
 * fornito quel parametro — un test "riuscirebbe" con un valore (tipicamente
 * la funzione nativa `Object`, stringificata) che l'utente non ha mai
 * scritto. Bug reale rilevato da `codex exec review` su questa stessa
 * milestone; stesso principio già applicato altrove nel progetto per le
 * chiavi di query/header/template (`router-cache.ts`,
 * `placeholder-resolver.ts`).
 */
export function readPathParamValue(
  params: Record<string, string>,
  name: string,
): string | undefined {
  return Object.hasOwn(params, name) ? params[name] : undefined;
}

/**
 * Path concreto della richiesta simulata: `/users/:id` + `{ id: "42" }` →
 * `/users/42`. Sostituzione per segmento (stesso perimetro di
 * `extractPathParamNames`, stesso `PARAM_SEGMENT_PATTERN`), non per occorrenza
 * regex sull'intera stringa: un nome di parametro può contenere `-` (vedi
 * sopra), quindi va sostituito l'intero segmento riconosciuto, non solo ciò
 * che seguirebbe un pattern più stretto tipo `[A-Za-z0-9_]+`. I valori sono
 * `encodeURIComponent`-ati perché la `Request` deve essere un URL valido;
 * Hono li decodifica poi esattamente come farebbe per una richiesta vera.
 */
export function substitutePathParams(path: string, params: Record<string, string>): string {
  return path
    .split("/")
    .map((segment) => {
      const match = PARAM_SEGMENT_PATTERN.exec(segment);
      if (!match) return segment;
      const value = readPathParamValue(params, match[1]);
      return value === undefined ? segment : encodeURIComponent(value);
    })
    .join("/");
}
