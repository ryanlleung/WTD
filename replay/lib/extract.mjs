// Pull named functions and one-line constants out of site/app.js as source text, so the
// replay runs the page's own position code rather than a copy of it. app.js keeps its
// functions inside a block, so they can't be imported; this reads them by name instead.
// If a name stops being found, the harness says which one: the app changed shape.
import { readFileSync } from "node:fs";

// Index just past the closing brace that matches the opening brace at `open`.
// Knows about strings, template literals (with ${} nesting) and comments, which is
// all the extracted functions contain (no regex literals).
export function matchBrace(src, open) {
  let depth = 0, i = open;
  const tmpl = [];                         // brace depth at which each open template's ${ began
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
    if (c === "/" && n === "*") { i = src.indexOf("*/", i) + 2; continue; }
    if (c === '"' || c === "'") { i++; while (src[i] !== c) { if (src[i] === "\\") i++; i++; } i++; continue; }
    if (c === "`" || (c === "}" && tmpl.length && tmpl[tmpl.length - 1] === depth)) {
      if (c === "}") { tmpl.pop(); depth--; }
      i++;
      while (i < src.length && src[i] !== "`") {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "$" && src[i + 1] === "{") { depth++; tmpl.push(depth); i += 2; break; }
        i++;
      }
      if (src[i] === "`") i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return i + 1; }
    i++;
  }
  throw new Error("unbalanced braces from " + open);
}

export function extractFunction(src, name) {
  const re = new RegExp(`(^|\\n)(async )?function ${name}\\(`);
  const m = re.exec(src);
  if (!m) throw new Error(`site/app.js no longer has function ${name}(); the replay adapter needs updating`);
  const start = m.index + m[1].length, open = src.indexOf("{", src.indexOf(")", start));
  return src.slice(start, matchBrace(src, open));
}

// A `const name = ...;` that fits on one line.
export function extractConst(src, name) {
  const m = new RegExp(`(^|\\n)const ${name} = [^\\n]*;`).exec(src);
  if (!m) throw new Error(`site/app.js no longer has const ${name}; the replay adapter needs updating`);
  return m[0].trim();
}

export function readApp(path) { return readFileSync(path, "utf8"); }
