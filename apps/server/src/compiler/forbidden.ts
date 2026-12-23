import type { Node, SourceFile } from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import {
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  isPropertyAssignment,
} from "typescript/ast/is";
import type { Problem } from "./project.ts";

/**
 * Le forme che esbuild risolve da solo, leggendo il disco del server senza
 * passare dal plugin. Si cercano nell'albero di TypeScript e non nel testo,
 * dove basterebbe un commento o un escape per nasconderle.
 */
export function forbiddenCalls(file: string, sourceFile: SourceFile): Problem[] {
  const problems: Problem[] = [];
  const report = (node: Node, message: string) => {
    problems.push(problemAt(file, sourceFile.text, node.getStart(sourceFile), message));
  };
  // Con una pila e non con la ricorsione: il codice può essere annidato a piacere.
  const pending: Node[] = [sourceFile];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) {
      report(node, "import() is not supported: use a static import");
    }
    // `require` come nome di proprietà è innocuo, in ogni altra posizione no:
    // `(require as any)(x)` per esbuild è una chiamata a `require`.
    const property =
      isPropertyAccessExpression(node) || isPropertyAssignment(node) ? node.name : undefined;
    node.forEachChild((child) => {
      if (isIdentifier(child) && child.text === "require" && child !== property) {
        report(child, "require is not supported: use a static import");
      }
      pending.push(child);
    });
  }
  return problems;
}

/** esbuild aprirebbe la source map indicata, ovunque si trovi. */
export function forbiddenSourceMaps(file: string, text: string): Problem[] {
  return [...text.matchAll(/sourceMappingURL\s*=/g)].map(({ index }) =>
    problemAt(file, text, index, "sourceMappingURL is not supported: remove it"),
  );
}

/** Traduce una posizione nel testo in riga e colonna, che partono da 1. */
export function problemAt(file: string, text: string, position: number, message: string): Problem {
  const before = text.slice(0, position).split("\n");
  return { file, line: before.length, column: (before.at(-1)?.length ?? 0) + 1, message };
}
