/**
 * Risoluzione dei placeholder `{{nomeRule}}` nel body di una risposta
 * (Milestone 7, FR-09). Collega il motore sandboxed di M6
 * (`./rule-executor.ts`) al body servito dal Mock Gateway (`./router-cache.ts`).
 *
 * ## Semantica (FR-09, esempi del product-spec)
 * Il template è un valore JSON qualsiasi, attraversato ricorsivamente. Per ogni
 * **stringa** incontrata:
 *
 * 1. **Whole-match** — la stringa è *esattamente* `{{nome}}` (nessun carattere
 *    prima o dopo): il nodo viene sostituito con il valore **grezzo**
 *    restituito dalla rule, preservandone il tipo. È il caso che il
 *    product-spec chiama esplicitamente in causa: `{"user": "{{currentUser}}"}`
 *    con una rule che restituisce `{"id": 42, "name": "Bianca"}` deve produrre
 *    `{"user": {"id": 42, "name": "Bianca"}}` — un oggetto JSON nidificato
 *    reale, **non** la stringa `"[object Object]"`.
 * 2. **Interpolazione** — la stringa *contiene* uno o più `{{nome}}` come
 *    sotto-parte (es. `"Hello {{username}}"`): ogni occorrenza viene sostituita
 *    dal risultato convertito a stringa. La conversione è `String(...)` per i
 *    valori primitivi e `JSON.stringify(...)` per oggetti e array — scelta
 *    esplicita di docs/roadmap.md (Milestone 7, task 1) per non produrre mai
 *    `[object Object]` in un body destinato a essere letto da un client.
 *
 * Le stringhe **senza** placeholder, e ogni nodo non-stringa, restano identici.
 *
 * ## Invarianti dichiarate
 * - **Nessuna memoizzazione.** Ogni occorrenza di un placeholder esegue la rule
 *   in modo indipendente, anche quando due occorrenze nello stesso body
 *   referenziano la stessa rule (docs/roadmap.md, Milestone 7, task 3). Una
 *   rule può legittimamente restituire un valore diverso ad ogni chiamata (un
 *   id casuale, un timestamp): cachearla per nome renderebbe quel
 *   comportamento silenziosamente sbagliato.
 * - **Nessun body parziale.** Al primo fallimento la risoluzione si ferma e
 *   l'intero body fallisce. Servire un JSON in cui alcuni placeholder sono
 *   risolti e altri no sarebbe la forma peggiore di errore: sintatticamente
 *   valido e semanticamente falso.
 * - **Nessun placeholder letterale sopravvive.** Un `{{nome}}` che non
 *   corrisponde ad alcuna Dynamic Rule è un errore di configurazione
 *   controllato (`UNKNOWN_RULE`), mai un `{{nome}}` lasciato nel body
 *   (docs/technical-spec.md, "Failure and recovery behavior").
 * - **Esecuzione sequenziale.** Le rule vengono eseguite una alla volta:
 *   ciascuna alloca un `Isolate` V8 dedicato, e un body con molti placeholder
 *   non deve poter aprirne un numero arbitrario in parallelo. Al volume atteso
 *   (technical-spec, "Performance / concurrency / scaling") il costo è
 *   irrilevante, il contenimento no.
 *
 * ## Perimetro deliberato: solo i valori, non le chiavi
 * I placeholder vengono risolti nei **valori** del template, non nei nomi delle
 * proprietà. Una chiave deve restare una stringa, quindi la sostituzione
 * tipizzata del punto (1) — il cuore di FR-09 — non le sarebbe applicabile, e
 * due chiavi che risolvessero allo stesso testo si sovrascriverebbero a vicenda
 * in modo non diagnosticabile. Il product-spec mostra placeholder unicamente in
 * posizione di valore.
 */
import type { MockRuleContext } from "@mockme/shared";

import { executeRule, type RuleExecutionErrorCode } from "./rule-executor.js";

/**
 * Sorgente di una rule per nome. È una `ReadonlyMap` e non una query: la
 * router-cache ne materializza uno snapshot ad ogni rebuild (vedi
 * ./router-cache.ts), coerentemente con il modello "cache derivata,
 * ricostruita ad ogni mutazione" già usato per le route.
 */
export type RuleSourceLookup = ReadonlyMap<string, string>;

/**
 * Il body referenzia una rule che non esiste nell'environment: errore di
 * configurazione, non errore di esecuzione. Il technical-spec ammette
 * esplicitamente un codice dedicato accanto a `RULE_EXECUTION_ERROR`
 * ("Failure and recovery behavior"); si sceglie quello dedicato perché la
 * causa, la diagnosi e la correzione sono diverse: qui non è stato eseguito
 * alcun codice utente, manca un collegamento tra due entità.
 */
export const UNKNOWN_RULE_ERROR_CODE = "UNKNOWN_RULE";

/**
 * Una rule referenziata esiste ma la sua esecuzione è fallita (timeout, limite
 * di memoria, eccezione applicativa, risultato non serializzabile). Stesso
 * codice previsto dal technical-spec, "Interfaces and contracts", con
 * `details.ruleName`.
 */
export const RULE_EXECUTION_ERROR_CODE = "RULE_EXECUTION_ERROR";

export interface PlaceholderResolutionError {
  code: typeof UNKNOWN_RULE_ERROR_CODE | typeof RULE_EXECUTION_ERROR_CODE;
  /** Rule coinvolta, sempre valorizzata: l'errore deve essere attribuibile (FR-12). */
  ruleName: string;
  message: string;
  /**
   * Codice di dettaglio dell'executor (`RULE_TIMEOUT`, `RULE_MEMORY_LIMIT`, …),
   * presente solo per `RULE_EXECUTION_ERROR`: distingue "la rule ha lanciato"
   * da "la rule è andata in timeout" senza moltiplicare i codici di primo
   * livello del contratto HTTP.
   */
  ruleErrorCode?: RuleExecutionErrorCode;
}

export type PlaceholderResolution =
  | { ok: true; value: unknown; executedRules: string[] }
  | { ok: false; error: PlaceholderResolutionError; executedRules: string[] };

/**
 * Un placeholder è `{{nome}}`. `\w+` è il perimetro richiesto dal milestone;
 * combacia con l'insieme di caratteri già imposto ai nomi di rule
 * (`dynamicRuleNameSchema` in `@mockme/shared`), con l'unica differenza che un
 * `{{9}}` è sintatticamente un placeholder pur non potendo mai corrispondere a
 * una rule: diventa quindi un `UNKNOWN_RULE` esplicito, non un residuo
 * letterale nel body.
 */
const PLACEHOLDER_PATTERN_SOURCE = "\\{\\{(\\w+)\\}\\}";
/** Match dell'intera stringa (caso 1: sostituzione tipizzata). */
const WHOLE_MATCH_PATTERN = new RegExp(`^${PLACEHOLDER_PATTERN_SOURCE}$`);

/**
 * Costruisce un matcher globale **nuovo ad ogni chiamata**: una `RegExp` con
 * flag `g` è stateful (`lastIndex`), e questo walker è asincrono — un'istanza
 * condivisa a livello di modulo verrebbe letta e riscritta da richieste
 * concorrenti tra un `await` e il successivo, producendo interpolazioni
 * troncate o duplicate in modo non riproducibile.
 */
function createGlobalPlaceholderMatcher(): RegExp {
  return new RegExp(PLACEHOLDER_PATTERN_SOURCE, "g");
}

/**
 * `true` se il template contiene almeno un placeholder in posizione di valore.
 *
 * Serve alla router-cache per decidere **a tempo di build** se una route è
 * statica: una route senza placeholder deve continuare a essere servita esattamente
 * come prima di M7, senza costruire il contesto di richiesta, senza leggere il
 * body e senza toccare il motore delle rule.
 */
export function templateContainsPlaceholder(template: unknown): boolean {
  if (typeof template === "string") {
    return createGlobalPlaceholderMatcher().test(template);
  }
  if (Array.isArray(template)) {
    return template.some((item) => templateContainsPlaceholder(item));
  }
  if (template !== null && typeof template === "object") {
    return Object.values(template).some((value) => templateContainsPlaceholder(value));
  }
  return false;
}

/**
 * Nomi di rule referenziati da un template, in posizione di valore (stesso
 * perimetro di `templateContainsPlaceholder`, di cui è la variante che
 * restituisce *quali* rule servono invece del solo "ce ne sono").
 *
 * Aggiunta nel Milestone 9: il Tester (`./route-tester.ts`) legge da DB, in
 * modo fresco, **solo** i sorgenti delle rule effettivamente referenziate dalla
 * route sotto test, invece di riusare lo snapshot in memoria della
 * router-cache. Il regex dei placeholder resta dichiarato una sola volta in
 * questo modulo: duplicarlo altrove significherebbe poter divergere in
 * silenzio dalla semantica di risoluzione reale.
 *
 * Un `Set` e non un array: l'ordine non è significativo e la stessa rule può
 * comparire più volte nello stesso template (ogni occorrenza verrà comunque
 * eseguita indipendentemente, vedi "Nessuna memoizzazione" qui sopra).
 */
export function collectPlaceholderNames(template: unknown): Set<string> {
  const names = new Set<string>();

  const visit = (node: unknown): void => {
    if (typeof node === "string") {
      const matcher = createGlobalPlaceholderMatcher();
      let match: RegExpExecArray | null;
      while ((match = matcher.exec(node)) !== null) {
        names.add(match[1]);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node !== null && typeof node === "object") {
      Object.values(node).forEach(visit);
    }
  };

  visit(template);
  return names;
}

/**
 * Conversione a stringa per il caso di interpolazione (caso 2).
 *
 * `String()` sui primitivi; `JSON.stringify` su oggetti e array, perché
 * `String({})` produrrebbe `"[object Object]"` — esattamente l'output che il
 * product-spec cita come esempio di comportamento sbagliato.
 * `null`/`undefined` seguono `String()` (`"null"`, `"undefined"`): il valore è
 * finito dentro una stringa più ampia scritta dall'utente, dove un buco
 * silenzioso sarebbe meno diagnosticabile di un token visibile.
 */
function toInterpolatedString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object") {
    return JSON.stringify(value) ?? String(value);
  }
  return String(value);
}

/**
 * Interruzione interna del walker. Il walker è ricorsivo e asincrono:
 * propagare il fallimento con un throw locale evita di intrecciare un
 * `Result` attraverso ogni livello di ricorsione, e garantisce per costruzione
 * che nessun ramo continui a risolvere dopo il primo errore. Non attraversa
 * mai il confine del modulo: `resolveResponseBodyTemplate` lo cattura e
 * restituisce sempre un valore.
 */
class PlaceholderResolutionFailure extends Error {
  constructor(readonly failure: PlaceholderResolutionError) {
    super(failure.message);
    this.name = "PlaceholderResolutionFailure";
  }
}

/**
 * Risolve i placeholder di un `responseBodyTemplate`.
 *
 * Non lancia mai: come `executeRule` (M6), ogni esito è rappresentato nel
 * valore di ritorno, così che il chiamante nel Gateway non abbia bisogno di un
 * try/catch per garantire che una rule non possa abbattere la richiesta.
 *
 * `executedRules` elenca, in ordine di esecuzione, le rule effettivamente
 * eseguite (con ripetizioni: una rule referenziata due volte compare due
 * volte). Alimenta il log strutturato del Gateway.
 */
export async function resolveResponseBodyTemplate(
  template: unknown,
  context: MockRuleContext,
  ruleSources: RuleSourceLookup,
): Promise<PlaceholderResolution> {
  const executedRules: string[] = [];

  async function runRule(ruleName: string): Promise<unknown> {
    const sourceTs = ruleSources.get(ruleName);
    if (sourceTs === undefined) {
      throw new PlaceholderResolutionFailure({
        code: UNKNOWN_RULE_ERROR_CODE,
        ruleName,
        message: `Il body della risposta referenzia il placeholder "{{${ruleName}}}", ma nessuna dynamic rule con questo nome esiste in questo environment.`,
      });
    }

    executedRules.push(ruleName);
    const result = await executeRule(sourceTs, context, { ruleName });
    if (!result.ok) {
      throw new PlaceholderResolutionFailure({
        code: RULE_EXECUTION_ERROR_CODE,
        ruleName,
        message: result.error.message,
        ruleErrorCode: result.error.code,
      });
    }
    return result.value;
  }

  async function resolveString(value: string): Promise<unknown> {
    const wholeMatch = WHOLE_MATCH_PATTERN.exec(value);
    if (wholeMatch) {
      // Caso 1: il valore grezzo della rule sostituisce il nodo, tipo incluso.
      return runRule(wholeMatch[1]);
    }

    // Caso 2: interpolazione. `String.prototype.replace` non può attendere una
    // Promise, quindi la sostituzione è esplicita e sequenziale.
    const matcher = createGlobalPlaceholderMatcher();
    let output = "";
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = matcher.exec(value)) !== null) {
      output += value.slice(lastIndex, match.index);
      output += toInterpolatedString(await runRule(match[1]));
      lastIndex = match.index + match[0].length;
    }

    // Nessuna occorrenza: si restituisce la stringa originale, non una copia
    // ricostruita.
    if (lastIndex === 0) return value;

    return output + value.slice(lastIndex);
  }

  async function resolveNode(node: unknown): Promise<unknown> {
    if (typeof node === "string") {
      return resolveString(node);
    }
    if (Array.isArray(node)) {
      const resolved: unknown[] = [];
      for (const item of node) {
        resolved.push(await resolveNode(item));
      }
      return resolved;
    }
    if (node !== null && typeof node === "object") {
      const resolved: Record<string, unknown> = {};
      for (const key of Object.keys(node)) {
        // `defineProperty` e non `resolved[key] = …`: il template arriva da una
        // colonna `jsonb` e può contenere una chiave letterale `__proto__`, che
        // con un assegnamento normale cambierebbe il prototype dell'oggetto
        // invece di diventare una proprietà — facendo sparire quella chiave dal
        // body servito.
        Object.defineProperty(resolved, key, {
          value: await resolveNode((node as Record<string, unknown>)[key]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return resolved;
    }
    // number, boolean, null, undefined: nessun placeholder possibile.
    return node;
  }

  try {
    return { ok: true, value: await resolveNode(template), executedRules };
  } catch (error) {
    if (error instanceof PlaceholderResolutionFailure) {
      return { ok: false, error: error.failure, executedRules };
    }
    // `executeRule` non lancia mai e il walker non produce altri throw: se si
    // arriva qui è un guasto del motore stesso, che va comunque restituito
    // come esito controllato e non propagato al Gateway.
    return {
      ok: false,
      error: {
        code: RULE_EXECUTION_ERROR_CODE,
        ruleName: executedRules[executedRules.length - 1] ?? "unknown",
        message: error instanceof Error ? error.message : String(error),
        ruleErrorCode: "RULE_INTERNAL_ERROR",
      },
      executedRules,
    };
  }
}
