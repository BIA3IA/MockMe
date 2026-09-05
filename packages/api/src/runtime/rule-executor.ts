/**
 * Motore di esecuzione sandboxed delle Dynamic Rules (Milestone 6).
 *
 * Questo è l'**unico** modulo che sa come compilare ed eseguire codice scritto
 * da un utente. Vedi docs/product-spec.md FR-08/FR-11/FR-12/FR-13 e
 * docs/technical-spec.md, sezione "Security and privacy".
 *
 * ## Trust boundary
 * Il sorgente di una rule è codice arbitrario di un utente, eseguito lato
 * server. La proprietà da garantire non è "il codice si comporta bene" ma
 * "qualunque cosa faccia, non può nuocere": nessun accesso a filesystem,
 * environment, database, `process`, moduli Node o rete; nessun modo di
 * bloccare o far crashare il processo host; nessun canale attraverso cui una
 * rule possa influenzare un'altra richiesta concorrente.
 *
 * ## Come viene garantita
 * 1. **Global scope vuoto.** Un `ivm.Isolate` è uno heap V8 separato e un suo
 *    `Context` nasce senza `require`, `process`, `fetch`, `console`, timer:
 *    non c'è niente da cui partire. Qui viene iniettato **solo** l'oggetto
 *    `context` (FR-10), e per copia strutturata (`ExternalCopy`), mai per
 *    riferimento: nel sandbox non entra alcun oggetto dell'host, quindi non
 *    esiste una catena di prototype/costruttori da risalire per raggiungerlo.
 *    In particolare **non** si esegue `jail.setSync('global', jail.derefInto())`
 *    (presente in molti esempi di isolated-vm per comodità): non serve alla
 *    rule e amplierebbe gratuitamente la superficie.
 * 2. **Isolate nuovo per invocazione**, mai riusato né messo in pool (scelta
 *    esplicita del technical-spec). Ne discendono due proprietà: nessuno stato
 *    può sopravvivere tra due esecuzioni, e il guasto di una rule non ha alcun
 *    canale per raggiungerne un'altra (FR-12).
 * 3. **Limiti hard.** `memoryLimit` sull'isolate e `timeout` sull'esecuzione.
 *    Si usa la variante **asincrona** `script.run(...)`: isolated-vm la esegue
 *    su un thread separato, quindi un `while (true) {}` in una rule non blocca
 *    l'event loop di Node — con `runSync` il processo host resterebbe fermo per
 *    tutta la durata del timeout, in contrasto diretto con FR-12.
 * 4. **Un solo valore attraversa il confine, ed è una stringa.** Il risultato
 *    viene serializzato in JSON *dentro* l'isolate e copiato fuori come testo:
 *    nessun oggetto esotico può materializzarsi nell'host, e il dominio dei
 *    tipi restituibili coincide con quello che FR-09 richiede al Gateway
 *    (string/number/boolean/null/object/array).
 * 5. **Nessun errore sfugge.** Timeout, superamento del limite di memoria,
 *    eccezione applicativa, risultato non serializzabile: tutto viene
 *    catturato e mappato su un `RuleExecutionError` strutturato. `executeRule`
 *    non rifiuta mai la promise e non lascia mai propagare un throw.
 *
 * ## Limite noto, dichiarato
 * `memoryLimit` è documentato da isolated-vm come una *guideline*: codice
 * ostile può arrivare a 2-3 volte il limite prima di essere terminato. È
 * accettabile qui (utenti interni, non un attaccante remoto) e comunque
 * delimitato: l'isolate viene sempre terminato, e con `memoryLimit` a 32MB il
 * caso peggiore resta ampiamente sotto la memoria del processo.
 */
import path from "node:path";

import esbuild from "esbuild";
import ivm from "isolated-vm";
import ts from "typescript";
import { MOCK_RULE_CONTEXT_DECLARATIONS, type MockRuleContext } from "@mockme/shared";
import type { RuleDiagnostic } from "@mockme/shared";

/** Nome della funzione generata che avvolge il corpo scritto dall'utente. */
const RULE_FUNCTION_NAME = "__mockmeRule";
/** Unico identificatore iniettato nel global scope dell'isolate. */
const CONTEXT_GLOBAL_NAME = "context";

/** Nome del file virtuale usato dal compile-gate (mai scritto su disco). */
const VIRTUAL_RULE_FILENAME = "/mockme-rule.ts";
/** Nome del file virtuale che contiene le dichiarazioni di `MockRuleContext`. */
const VIRTUAL_DECLARATIONS_FILENAME = "/mockme-rule-context.d.ts";

export interface RuleExecutorLimits {
  /** Tempo massimo di esecuzione della rule, in millisecondi. */
  timeoutMs: number;
  /** Limite di memoria dell'isolate, in MB (minimo consentito da V8: 8). */
  memoryLimitMb: number;
  /**
   * Lunghezza massima del JSON restituito. Serve a impedire che una rule,
   * pur restando dentro il limite di memoria dell'isolate, forzi la copia di
   * decine di MB verso l'host ad ogni richiesta.
   */
  maxResultLength: number;
}

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Default entro gli intervalli fissati dal technical-spec (timeout 50–200ms,
 * memoria 32–64MB). Si sceglie il valore più stretto dell'intervallo di
 * memoria: una rule manipola piccoli valori JSON, non ha bisogno di più, e un
 * limite più basso rende il contenimento più rapido.
 */
export const DEFAULT_RULE_EXECUTOR_LIMITS: RuleExecutorLimits = {
  timeoutMs: positiveIntFromEnv("RULE_TIMEOUT_MS", 150),
  memoryLimitMb: positiveIntFromEnv("RULE_MEMORY_LIMIT_MB", 32),
  maxResultLength: positiveIntFromEnv("RULE_MAX_RESULT_LENGTH", 1_000_000),
};

export type RuleExecutionErrorCode =
  /** La rule ha superato il tempo massimo di esecuzione. */
  | "RULE_TIMEOUT"
  /** La rule ha superato il limite di memoria dell'isolate. */
  | "RULE_MEMORY_LIMIT"
  /** La rule ha lanciato un'eccezione (errore applicativo dell'utente). */
  | "RULE_RUNTIME_ERROR"
  /** Il sorgente non è transpilabile (non dovrebbe accadere: c'è il compile-gate). */
  | "RULE_TRANSPILE_ERROR"
  /** Il valore restituito non è rappresentabile in JSON (es. una funzione). */
  | "RULE_RESULT_NOT_SERIALIZABLE"
  /** Il valore restituito supera `maxResultLength`. */
  | "RULE_RESULT_TOO_LARGE"
  /** Il contesto fornito non è copiabile nella sandbox. */
  | "RULE_CONTEXT_NOT_TRANSFERABLE"
  /** Guasto imprevisto del motore stesso (non della rule). */
  | "RULE_INTERNAL_ERROR";

export interface RuleExecutionError {
  code: RuleExecutionErrorCode;
  /** Nome della rule, per rendere l'errore attribuibile (FR-12). */
  ruleName: string;
  message: string;
}

export type RuleExecutionResult =
  { ok: true; value: unknown } | { ok: false; error: RuleExecutionError };

export interface ExecuteRuleOptions extends Partial<RuleExecutorLimits> {
  /** Nome della rule, riportato in `error.ruleName`. */
  ruleName?: string;
}

export interface RuleValidationResult {
  valid: boolean;
  diagnostics: RuleDiagnostic[];
}

/**
 * Avvolge il corpo scritto dall'utente in una funzione con `context` come
 * primo parametro.
 *
 * `request` e `timestamp` sono parametri aggiuntivi perché il product-spec
 * mostra rule scritte come `return request.params.id;`: entrambe le forme
 * devono funzionare. Conseguenza dichiarata: una rule che dichiara
 * `const request = ...` ottiene un errore di ridichiarazione — sgradevole ma
 * esplicito, e intercettato dal compile-gate al salvataggio.
 *
 * Compile-gate ed esecuzione usano **questa stessa funzione**: se divergessero,
 * esisterebbe codice che supera la validazione ma fallisce a tempo di richiesta
 * (o viceversa).
 */
function buildRuleFunctionSource(sourceTs: string): string {
  return (
    `function ${RULE_FUNCTION_NAME}(${CONTEXT_GLOBAL_NAME}: MockRuleContext, request: MockRuleRequestContext, timestamp: string) {\n` +
    `${sourceTs}\n` +
    `}\n`
  );
}

/** Righe generate prima del codice utente dentro `buildRuleFunctionSource`. */
const RULE_FUNCTION_PRELUDE_LINES = 1;

/**
 * Codifica una stringa come letterale JavaScript sicuro da incorporare in uno
 * script generato.
 *
 * `JSON.stringify` produce già un letterale valido (la sintassi delle stringhe
 * JSON è un sottoinsieme di quella JS); U+2028/U+2029 sono legali nei letterali
 * JS solo da ES2019 e vengono comunque escapati qui, per non dipendere dalla
 * versione del parser che li leggerà.
 */
function toJsStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// ---------------------------------------------------------------------------
// Compile-gate (a tempo di salvataggio)
// ---------------------------------------------------------------------------

/**
 * `lib.es2022.d.ts` e **non** `lib.es2022.full.d.ts`: la variante `full`
 * include `lib.dom.d.ts`, che dichiara `fetch`, `console`, `setTimeout`. Con
 * quelle dichiarazioni visibili, `fetch("http://…")` supererebbe il
 * type-check e fallirebbe solo a tempo di richiesta. Escludendo la DOM lib,
 * ogni tentativo di raggiungere l'host viene rifiutato già al salvataggio con
 * un messaggio leggibile: il compile-gate diventa così anche una prima linea
 * di difesa, mentre l'isolate resta l'unico confine di sicurezza reale.
 */
const DEFAULT_LIB_FILENAME = "lib.es2022.d.ts";

const COMPILE_GATE_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  lib: [DEFAULT_LIB_FILENAME],
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  allowJs: false,
  // Nessun `@types/*` deve entrare nella compilazione: `types: []` e
  // `typeRoots: []` impediscono che, ad esempio, i tipi di Node presenti nel
  // node_modules di questo package rendano `process`/`require` dichiarati.
  types: [],
  typeRoots: [],
  moduleResolution: ts.ModuleResolutionKind.Node10,
  noResolve: true,
};

/**
 * I file di libreria sono identici ad ogni validazione: parsarli una volta
 * sola evita di ricostruire da zero qualche MB di dichiarazioni ad ogni
 * salvataggio (e ad ogni test).
 */
const libSourceFileCache = new Map<string, ts.SourceFile>();

function getLibSourceFile(fileName: string): ts.SourceFile | undefined {
  const cached = libSourceFileCache.get(fileName);
  if (cached) return cached;

  // Solo il basename viene usato per comporre il path: il nome arriva da
  // TypeScript stesso (riferimenti `/// <reference lib="…" />` interni alle
  // lib), ma restare dentro la directory delle lib per costruzione impedisce
  // che una futura modifica trasformi questo lookup in una lettura arbitraria
  // del filesystem.
  const libDirectory = path.dirname(ts.getDefaultLibFilePath(COMPILE_GATE_OPTIONS));
  const contents = ts.sys.readFile(path.join(libDirectory, path.basename(fileName)));
  if (contents === undefined) return undefined;

  const sourceFile = ts.createSourceFile(fileName, contents, ts.ScriptTarget.ES2022, true);
  libSourceFileCache.set(fileName, sourceFile);
  return sourceFile;
}

function mapDiagnosticCategory(category: ts.DiagnosticCategory): RuleDiagnostic["category"] {
  switch (category) {
    case ts.DiagnosticCategory.Error:
      return "error";
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "suggestion";
    default:
      return "message";
  }
}

/**
 * Quando un identificatore non esiste, TypeScript aggiunge un suggerimento del
 * tipo "Do you need to install type definitions for node? Try
 * `npm i --save-dev @types/node`…". Per chi scrive una rule quel consiglio è
 * **attivamente sbagliato**: `process`, `require` e simili non mancano per una
 * dipendenza assente, mancano perché nella sandbox non esistono e non
 * esisteranno. Il suggerimento viene quindi sostituito con la ragione reale.
 */
function clarifyMissingGlobalMessage(message: string): string {
  const suggestionIndex = message.indexOf("Do you need to install type definitions");
  if (suggestionIndex === -1) return message;
  return `${message.slice(0, suggestionIndex).trim()} Le Dynamic Rule girano in una sandbox isolata che non espone le API di Node (process, require, fetch, console, timer): non è una dipendenza mancante.`;
}

/**
 * Riporta una diagnostica dalle coordinate del file virtuale a quelle del
 * sorgente scritto dall'utente. Le righe fuori dal blocco utente (tipicamente
 * un errore segnalato sulla parentesi di chiusura generata, per esempio con
 * graffe non bilanciate) vengono agganciate all'estremo più vicino del codice
 * utente invece di riportare un numero di riga che in editor non esiste.
 */
function toUserDiagnostic(
  diagnostic: ts.Diagnostic,
  fullSource: string,
  userLineOffset: number,
  userLineCount: number,
): RuleDiagnostic {
  const message = clarifyMissingGlobalMessage(
    ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
  );
  let line = 1;
  let column = 1;

  if (diagnostic.file && diagnostic.start !== undefined) {
    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    line = position.line + 1 - userLineOffset;
    column = position.character + 1;
  } else {
    // Diagnostica senza posizione (es. errore di opzioni del compilatore).
    void fullSource;
  }

  return {
    message,
    line: Math.min(Math.max(line, 1), Math.max(userLineCount, 1)),
    column: Math.max(column, 1),
    code: diagnostic.code,
    category: mapDiagnosticCategory(diagnostic.category),
  };
}

/**
 * Compile-gate (FR-11): verifica che il sorgente di una rule compili, con
 * type-check completo, **prima** che venga accettato dal salvataggio.
 *
 * Perché un `ts.Program` e non `ts.transpileModule({ reportDiagnostics: true })`:
 * `transpileModule` raccoglie solo diagnostica **sintattica** (e le opzioni del
 * compilatore) — è documentato nel sorgente di TypeScript, che in quella
 * modalità chiama unicamente `getSyntacticDiagnostics`/`getOptionsDiagnostics`.
 * Un errore di tipo come `context.request.nope` passerebbe indisturbato,
 * violando FR-11 ("errori di sintassi/tipo"). Un `Program` costruito su un
 * `CompilerHost` interamente in memoria fornisce anche la diagnostica
 * semantica, senza toccare il filesystem se non per le lib di TypeScript.
 *
 * Come `executeRule`, **non lancia mai**: il compilatore TypeScript è a sua
 * volta codice che gira su input utente e può fallire in modo non graduale (il
 * suo parser è ricorsivo, quindi un sorgente con annidamento estremo lo manda
 * in `RangeError: Maximum call stack size exceeded` ben prima del limite di
 * lunghezza accettato dallo schema). Lasciar propagare quell'eccezione
 * trasformerebbe un input malformato in un `500` invece del `422
 * RULE_COMPILE_ERROR` promesso dal contratto.
 */
export function validateRuleSource(sourceTs: string): RuleValidationResult {
  try {
    return runCompileGate(sourceTs);
  } catch (error) {
    return {
      valid: false,
      diagnostics: [
        {
          message: `Il sorgente non è analizzabile dal compilatore TypeScript (probabilmente troppo complesso o annidato): ${messageOf(error)}`,
          line: 1,
          column: 1,
          // 0 = diagnostica prodotta da MockMe, non da un codice di errore
          // reale del compilatore TypeScript.
          code: 0,
          category: "error",
        },
      ],
    };
  }
}

function runCompileGate(sourceTs: string): RuleValidationResult {
  const declarationsSource = MOCK_RULE_CONTEXT_DECLARATIONS;
  const ruleFunctionSource = buildRuleFunctionSource(sourceTs);
  const userLineOffset = RULE_FUNCTION_PRELUDE_LINES;
  const userLineCount = sourceTs.split("\n").length;

  const virtualFiles = new Map<string, string>([
    [VIRTUAL_DECLARATIONS_FILENAME, declarationsSource],
    [VIRTUAL_RULE_FILENAME, ruleFunctionSource],
  ]);

  const host: ts.CompilerHost = {
    getSourceFile: (fileName, languageVersion) => {
      const virtual = virtualFiles.get(fileName);
      if (virtual !== undefined) {
        return ts.createSourceFile(fileName, virtual, languageVersion, true);
      }
      return getLibSourceFile(fileName);
    },
    getDefaultLibFileName: () => DEFAULT_LIB_FILENAME,
    // La compilazione è `noEmit`: nessuna scrittura deve poter avvenire, e
    // lasciare qui l'implementazione di default (che scriverebbe su disco)
    // sarebbe un rischio gratuito in un percorso che processa input utente.
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    getCanonicalFileName: (fileName) => fileName,
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    fileExists: (fileName) =>
      virtualFiles.has(fileName) || getLibSourceFile(fileName) !== undefined,
    readFile: (fileName) => virtualFiles.get(fileName) ?? getLibSourceFile(fileName)?.text,
  };

  const program = ts.createProgram(
    [VIRTUAL_DECLARATIONS_FILENAME, VIRTUAL_RULE_FILENAME],
    COMPILE_GATE_OPTIONS,
    host,
  );

  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    // Le lib di TypeScript non sono input dell'utente: un problema lì sarebbe
    // un bug di configurazione nostro, non un errore da mostrare in editor.
    .filter((diagnostic) => !diagnostic.file || virtualFiles.has(diagnostic.file.fileName))
    .map((diagnostic) =>
      toUserDiagnostic(diagnostic, ruleFunctionSource, userLineOffset, userLineCount),
    );

  return {
    valid: diagnostics.every((diagnostic) => diagnostic.category !== "error"),
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Esecuzione (a tempo di richiesta)
// ---------------------------------------------------------------------------

/**
 * Script eseguito dentro l'isolate.
 *
 * Serializza il risultato in JSON **dentro la sandbox**: attraverso il confine
 * passa quindi una sola stringa. Le forme non rappresentabili in JSON (una
 * funzione, un Symbol) fanno sparire la chiave `value`, il che permette
 * all'host di distinguerle senza doversi fidare di un messaggio d'errore
 * costruito dentro la sandbox.
 *
 * ## Semantica dichiarata: il valore di una rule è un valore JSON
 * Il risultato finisce nel body di una risposta HTTP JSON, quindi il dominio
 * dei tipi è quello di JSON e la conversione segue esattamente le regole di
 * `JSON.stringify`. Le conseguenze sono deliberate, non incidentali:
 * - `undefined` e le funzioni **annidati** in un oggetto vengono omessi
 *   (`{ a: undefined }` → `{}`), e in un array diventano `null`;
 * - `NaN` e `±Infinity` diventano `null` (non esistono in JSON);
 * - `Date` diventa la sua stringa ISO, via `toJSON`.
 * Solo un valore **di primo livello** non rappresentabile viene rifiutato con
 * `RULE_RESULT_NOT_SERIALIZABLE`, perché lì l'intero risultato andrebbe
 * perduto. Rifiutare ricorsivamente anche i casi annidati significherebbe
 * respingere `{ a: undefined }`, che in JavaScript è idiomatico e che qualunque
 * API JSON tratta allo stesso modo. Questa semantica è fissata dai test in
 * `test/rule-executor-security.test.ts` così che resti una scelta esplicita e
 * non una proprietà accidentale su cui M7 potrebbe inciampare.
 *
 * ## Perché il codice utente non viene concatenato qui dentro
 * Il codice della rule compare in questo script **solo come letterale di
 * stringa**, passato a `new Function`. Concatenarlo direttamente lo renderebbe
 * capace di alterare la struttura dello script: un sorgente come
 * `} return '{"kind":"value","value":"…"}'; function u(){` chiuderebbe in
 * anticipo la funzione generata e prenderebbe il posto dell'envelope prodotto
 * qui sotto, aggirando il controllo su `maxResultLength` (verificato: era
 * possibile far uscire 200.000 caratteri con il limite impostato a 100).
 *
 * Con `new Function` quel controllo non è più aggirabile, per due ragioni
 * indipendenti: qualunque cosa l'utente scriva resta confinata dentro il corpo
 * della funzione compilata dinamicamente, e il corpo di una `new Function`
 * viene compilato nello scope **globale** — non vede quindi `__result`,
 * `__json` né gli altri identificatori di questa IIFE, e non può ridefinirli.
 * Il compile-gate rifiuta comunque sorgenti di questo tipo, ma il motore non
 * deve dipendere dal compile-gate per la propria integrità strutturale: in M7 e
 * M9 eseguirà sorgenti che arrivano da percorsi diversi dal salvataggio.
 */
function buildIsolateScript(ruleJs: string, maxResultLength: number): string {
  return `(function () {
var __factory = new Function(${toJsStringLiteral(`${ruleJs}\nreturn ${RULE_FUNCTION_NAME};`)});
var __rule = __factory();
if (typeof __rule !== "function") { return '{"kind":"notAFunction"}'; }
var __result = __rule(${CONTEXT_GLOBAL_NAME}, ${CONTEXT_GLOBAL_NAME}.request, ${CONTEXT_GLOBAL_NAME}.timestamp);
if (__result === undefined) { return '{"kind":"undefined"}'; }
if (
  __result !== null &&
  (typeof __result === "object" || typeof __result === "function") &&
  typeof __result.then === "function"
) {
  // Una rule è sincrona per costruzione (nella sandbox non esiste alcuna API
  // asincrona). Senza questo controllo un \`return (async () => …)()\` finirebbe
  // serializzato come \`{}\`, cioè un risultato silenziosamente sbagliato nel
  // body della risposta: meglio un errore esplicito.
  return '{"kind":"promise"}';
}
var __json = JSON.stringify({ kind: "value", value: __result });
if (__json.length > ${maxResultLength}) {
  return '{"kind":"tooLarge","length":' + __json.length + '}';
}
return __json;
})()`;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && typeof error.message === "string") return error.message;
  return String(error);
}

/**
 * Classifica un errore proveniente dall'isolate.
 *
 * isolated-vm segnala sia il timeout sia il superamento del limite di memoria
 * come `RangeError`: a distinguerli resta il messaggio. La classificazione è
 * volutamente permissiva (più pattern per lo stesso esito) e ha un fallback
 * esplicito su `RULE_RUNTIME_ERROR`, così che un messaggio inatteso di una
 * versione futura della libreria produca comunque un errore controllato e mai
 * un'eccezione non gestita.
 */
function classifyExecutionError(error: unknown, ruleName: string): RuleExecutionError {
  const message = messageOf(error);

  if (/timed out|timeout/i.test(message)) {
    return {
      code: "RULE_TIMEOUT",
      ruleName,
      message: `La rule "${ruleName}" ha superato il tempo massimo di esecuzione.`,
    };
  }

  if (
    /allocation failed|out of memory|heap out of memory|memory limit|Isolate (was )?disposed/i.test(
      message,
    )
  ) {
    return {
      code: "RULE_MEMORY_LIMIT",
      ruleName,
      message: `La rule "${ruleName}" ha superato il limite di memoria consentito.`,
    };
  }

  return {
    code: "RULE_RUNTIME_ERROR",
    ruleName,
    message,
  };
}

/**
 * Transpila il sorgente TS della rule a JS puro.
 *
 * Nessun type-check qui: è già garantito dal compile-gate al salvataggio
 * (docs/technical-spec.md). esbuild si limita a rimuovere le annotazioni di
 * tipo, che è tutto ciò che serve a tempo di richiesta.
 */
function transpileRule(
  sourceTs: string,
): { ok: true; js: string } | { ok: false; message: string } {
  try {
    const { code } = esbuild.transformSync(buildRuleFunctionSource(sourceTs), {
      loader: "ts",
      target: "es2022",
      sourcemap: false,
    });
    return { ok: true, js: code };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

interface RuleEnvelope {
  kind?: unknown;
  value?: unknown;
  length?: unknown;
}

/**
 * Esegue una Dynamic Rule in sandbox e ne restituisce il valore.
 *
 * Non lancia e non rifiuta **mai**: ogni esito, incluso il guasto del motore
 * stesso, è rappresentato nel valore di ritorno (FR-12). Un chiamante non ha
 * quindi bisogno di un try/catch attorno a questa funzione per garantire che
 * una rule non possa abbattere la richiesta in corso — né tantomeno il
 * processo.
 */
export async function executeRule(
  sourceTs: string,
  context: MockRuleContext,
  options: ExecuteRuleOptions = {},
): Promise<RuleExecutionResult> {
  const ruleName = options.ruleName ?? "anonymous";
  const timeoutMs = options.timeoutMs ?? DEFAULT_RULE_EXECUTOR_LIMITS.timeoutMs;
  const memoryLimitMb = options.memoryLimitMb ?? DEFAULT_RULE_EXECUTOR_LIMITS.memoryLimitMb;
  const maxResultLength = options.maxResultLength ?? DEFAULT_RULE_EXECUTOR_LIMITS.maxResultLength;

  const transpiled = transpileRule(sourceTs);
  if (!transpiled.ok) {
    return {
      ok: false,
      error: { code: "RULE_TRANSPILE_ERROR", ruleName, message: transpiled.message },
    };
  }

  let isolate: ivm.Isolate | undefined;
  let isolateContext: ivm.Context | undefined;
  let contextCopy: ivm.ExternalCopy<MockRuleContext> | undefined;

  try {
    isolate = new ivm.Isolate({
      memoryLimit: memoryLimitMb,
      // Decisione architetturale (rivista dall'orchestratore dopo la review
      // di Codex): `onCatastrophicError` NON è il percorso "runtime error di
      // una rule" che FR-13 vuole gestire in modo controllato — quello è già
      // coperto altrove (timeout, memory-limit, eccezioni applicative, tutti
      // catturati come normali rifiuti/eccezioni JS da `script.run`, senza
      // mai arrivare qui). Questo callback scatta solo quando V8 stesso
      // segnala che l'isolate ha perso l'integrità in un modo irrecuperabile
      // (bug interno di V8, corruzione) — una categoria di errore
      // qualitativamente diversa e molto più rara. Continuare a servire
      // altre richieste in un processo il cui motore JS ha segnalato
      // corruzione è un rischio peggiore di un riavvio controllato (stato
      // indefinito, potenzialmente non contenuto al solo isolate coinvolto).
      // Si segue quindi la raccomandazione ufficiale di isolated-vm:
      // `process.abort()` (non `process.exit`, per non lasciare eseguire
      // altro codice JS/handler di uscita in uno stato dichiarato non
      // sicuro). Il deployment DEVE quindi girare sotto un supervisore di
      // processo con riavvio automatico (systemd `Restart=always`, pm2,
      // policy di restart di Docker) — requisito comunque implicito per
      // qualunque servizio Node in produzione, reso qui esplicito perché
      // questo è l'unico punto del codice che può deliberatamente terminare
      // il processo.
      onCatastrophicError: (message) => {
        console.error(
          JSON.stringify({
            level: "fatal",
            event: "rule_isolate_catastrophic_error",
            ruleName,
            message,
            timestamp: new Date().toISOString(),
          }),
        );
        process.abort();
      },
    });

    isolateContext = await isolate.createContext();

    // Unico valore iniettato nel global scope, e per copia: `ExternalCopy`
    // esegue una structured clone, che per costruzione non può trasportare
    // funzioni né riferimenti a oggetti dell'host.
    try {
      contextCopy = new ivm.ExternalCopy(context);
      await isolateContext.global.set(CONTEXT_GLOBAL_NAME, contextCopy.copyInto());
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "RULE_CONTEXT_NOT_TRANSFERABLE",
          ruleName,
          message: `Il contesto della richiesta non è copiabile nella sandbox: ${messageOf(error)}`,
        },
      };
    }

    const script = await isolate.compileScript(buildIsolateScript(transpiled.js, maxResultLength), {
      filename: `file:///mockme-rule-${encodeURIComponent(ruleName)}.js`,
    });

    // Variante asincrona (non `runSync`): l'esecuzione avviene su un thread
    // separato, quindi un loop infinito nella rule non blocca l'event loop del
    // processo host per tutta la durata del timeout.
    const raw: unknown = await script.run(isolateContext, { timeout: timeoutMs, copy: true });

    if (typeof raw !== "string") {
      return {
        ok: false,
        error: {
          code: "RULE_INTERNAL_ERROR",
          ruleName,
          message: "Il motore di esecuzione ha restituito un risultato in un formato inatteso.",
        },
      };
    }

    let envelope: RuleEnvelope;
    try {
      envelope = JSON.parse(raw) as RuleEnvelope;
    } catch {
      return {
        ok: false,
        error: {
          code: "RULE_INTERNAL_ERROR",
          ruleName,
          message: "Il risultato della rule non è un JSON valido.",
        },
      };
    }

    if (envelope.kind === "undefined") {
      return { ok: true, value: undefined };
    }
    if (envelope.kind === "tooLarge") {
      return {
        ok: false,
        error: {
          code: "RULE_RESULT_TOO_LARGE",
          ruleName,
          message: `Il valore restituito dalla rule "${ruleName}" supera il limite consentito (${String(envelope.length)} > ${maxResultLength}).`,
        },
      };
    }
    if (envelope.kind === "notAFunction") {
      // Il sorgente ha alterato la struttura della funzione generata (tipicamente
      // chiudendone in anticipo il corpo con una graffa). Il compile-gate lo
      // rifiuta al salvataggio; qui si risponde comunque in modo controllato.
      return {
        ok: false,
        error: {
          code: "RULE_RUNTIME_ERROR",
          ruleName,
          message: `Il sorgente della rule "${ruleName}" non definisce un corpo di funzione valido.`,
        },
      };
    }
    if (envelope.kind === "promise") {
      return {
        ok: false,
        error: {
          code: "RULE_RESULT_NOT_SERIALIZABLE",
          ruleName,
          message: `La rule "${ruleName}" ha restituito una Promise: le rule sono sincrone e devono restituire direttamente un valore JSON.`,
        },
      };
    }
    if (!("value" in envelope)) {
      return {
        ok: false,
        error: {
          code: "RULE_RESULT_NOT_SERIALIZABLE",
          ruleName,
          message: `La rule "${ruleName}" ha restituito un valore non rappresentabile in JSON (ad esempio una funzione).`,
        },
      };
    }

    return { ok: true, value: envelope.value };
  } catch (error) {
    return { ok: false, error: classifyExecutionError(error, ruleName) };
  } finally {
    // L'ordine conta: rilasciare le risorse prima di distruggere l'isolate.
    // `dispose()` è comunque incondizionato — è ciò che garantisce che nessun
    // isolate sopravviva alla richiesta che lo ha creato, nemmeno lungo un
    // percorso d'errore.
    try {
      contextCopy?.release();
    } catch {
      /* già rilasciato */
    }
    try {
      isolateContext?.release();
    } catch {
      /* già rilasciato */
    }
    try {
      if (isolate && !isolate.isDisposed) isolate.dispose();
    } catch {
      /* già distrutto */
    }
  }
}
