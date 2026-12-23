import { SourceMap } from "node:module";
import { PROJECT_NAMESPACE } from "./bundle.ts";

export interface SourceLocation {
  file: string;
  /** Riga e colonna partono da 1. */
  line: number;
  column: number;
}

const FRAME = /handler\.js:(\d+):(\d+)/;

/**
 * Il punto del codice originale da cui parte un errore: il primo passaggio dello
 * stack che appartiene al progetto. Salta quelli dentro `mockme` e nella sandbox.
 */
export function findErrorLocation(stack: string, map: string): SourceLocation | undefined {
  const sourceMap = new SourceMap(JSON.parse(map));
  for (const line of stack.split("\n")) {
    const match = FRAME.exec(line);
    if (!match) continue;
    const origin = sourceMap.findOrigin(Number(match[1]), Number(match[2]));
    if (!("fileName" in origin) || !origin.fileName?.startsWith(`${PROJECT_NAMESPACE}:`)) continue;
    return {
      file: origin.fileName.slice(PROJECT_NAMESPACE.length + 1),
      line: origin.lineNumber,
      column: origin.columnNumber,
    };
  }
  return undefined;
}
