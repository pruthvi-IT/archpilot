import { isMap, isScalar, parseDocument } from "yaml";
import { compareLabels } from "./order.js";

export const packageName = /^[a-z][a-z0-9_]{0,63}$/;
export type DartProject = { name: string; kind: "flutter" | "dart"; root: string; declaredPackages: string[] };
export const layers = ["presentation", "domain", "data", "core", "shared", "unclassified"] as const;
export type Layer = typeof layers[number];
export const directiveKinds = ["import", "export", "part", "part_of"] as const;
type Kind = typeof directiveKinds[number];

export function pubspec(text: string, root: string): DartProject | undefined {
  try {
    const document = parseDocument(text, { schema: "core", strict: true, uniqueKeys: true, logLevel: "silent" });
    if (document.errors.length || document.warnings.length || !isMap(document.contents)) return;
    const name = document.get("name");
    if (typeof name !== "string" || !packageName.test(name)) return;
    const names = new Set<string>();
    let flutter = isMap(document.get("flutter", true));
    for (const key of ["dependencies", "dev_dependencies", "dependency_overrides"]) {
      const map = document.get(key, true);
      if (!isMap(map)) continue;
      for (const pair of map.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== "string" || !packageName.test(pair.key.value)) continue;
        const value = pair.value;
        if (isMap(value) && value.get("sdk") === "flutter") flutter = true;
        names.add(pair.key.value);
      }
    }
    return { name, kind: flutter ? "flutter" : "dart", root, declaredPackages: [...names].sort(compareLabels) };
  } catch { return; }
}

export function classify(path: string): { feature?: string; layer: Layer } {
  const parts = path.split("/");
  const feature = parts[0] === "lib" && parts[1] === "features" && parts.length >= 4 ? parts[2] : undefined;
  const folder = parts[0] === "lib" ? parts[feature ? 3 : 1] : undefined;
  if (folder === "infrastructure") return { feature, layer: "shared" };
  return { feature, layer: layers.find(layer => layer === folder) ?? "unclassified" };
}

const quoted = /^r?(?:'''|"""|'|")/;
const interpolationClosers = new Map([["{", "}"], ["[", "]"], ["(", ")"]]);
const interpolationDepthLimit = 32;

// Lexes Dart trivia and opaque strings; only the leading directive block is interpreted.
// No AST, analyzer, constant evaluation, build resolver, or Dart execution is involved.
export type DartToken = { token: string; start: number; end: number; value?: string };

export class DartLexer {
  private cursor = 0;
  constructor(private readonly text: string) {}

  private trivia() {
    while (this.cursor < this.text.length) {
      if (/\s/.test(this.text[this.cursor])) { this.cursor++; continue; }
      if (this.text.startsWith("//", this.cursor) || (this.cursor === 0 && this.text.startsWith("#!"))) {
        while (this.cursor < this.text.length && !/[\r\n]/.test(this.text[this.cursor])) this.cursor++;
        continue;
      }
      if (!this.text.startsWith("/*", this.cursor)) break;
      let depth = 1;
      this.cursor += 2;
      while (depth && this.cursor < this.text.length) {
        if (this.text.startsWith("/*", this.cursor)) { depth++; this.cursor += 2; }
        else if (this.text.startsWith("*/", this.cursor)) { depth--; this.cursor += 2; }
        else this.cursor++;
      }
      if (depth) return false;
    }
    return true;
  }

  // Interpolation is opaque to both consumers: nested strings and delimiters
  // are walked only to locate the outer literal's end, never emitted as tokens.
  private interpolation(depth: number) {
    const expected = ["}"];
    let hasExpression = false;
    for (let item = this.token(depth); item; item = this.token(depth)) {
      const value = item.token;
      if (value === "#unsupported") return false;
      const closer = interpolationClosers.get(value);
      if (closer) expected.push(closer);
      else if (["}", "]", ")"].includes(value)) {
        if (value !== expected.pop()) return false;
        if (!expected.length) return hasExpression;
      }
      hasExpression = true;
    }
    return false;
  }

  token(depth = 0): DartToken | undefined {
    if (!this.trivia()) return { token: "#unsupported", start: this.cursor, end: this.cursor };
    const start = this.cursor;
    const ch = this.text[start];
    if (!ch) return undefined;
    if (ch === "\"" || ch === "'" || (ch === "r" && /['"]/.test(this.text[start + 1] ?? ""))) {
      const opening = quoted.exec(this.text.slice(start, start + 4))![0];
      const raw = opening.startsWith("r");
      const delimiter = raw ? opening.slice(1) : opening;
      this.cursor += opening.length;
      const content = this.cursor;
      let simple = delimiter.length === 1;
      while (this.cursor < this.text.length) {
        if (this.text.startsWith(delimiter, this.cursor)) {
          const value = simple ? this.text.slice(content, this.cursor) : undefined;
          this.cursor += delimiter.length;
          return { token: "#string", value, start, end: this.cursor };
        }
        const next = this.text[this.cursor++];
        if (!raw && next === "$") {
          simple = false; // A dynamic string must never be accepted as a directive URI.
          if (this.text[this.cursor] === "{") {
            this.cursor++;
            if (depth >= interpolationDepthLimit || !this.interpolation(depth + 1)) break;
          } else {
            if (!/[A-Za-z_]/.test(this.text[this.cursor] ?? "")) break;
            while (/[A-Za-z0-9_]/.test(this.text[this.cursor] ?? "")) this.cursor++;
          }
        }
        if (!raw && next === "\\") { simple = false; this.cursor++; }
        if (delimiter.length === 1 && /[\r\n]/.test(next)) break;
      }
      this.cursor = this.text.length;
      return { token: "#unsupported", start, end: this.cursor };
    }
    if (/[A-Za-z_$]/.test(ch)) {
      this.cursor++;
      while (/[A-Za-z0-9_$]/.test(this.text[this.cursor] ?? "")) this.cursor++;
      return { token: this.text.slice(start, this.cursor), start, end: this.cursor };
    }
    if (/[0-9]/.test(ch)) {
      this.cursor++;
      while (/[0-9A-Za-z_]/.test(this.text[this.cursor] ?? "")) this.cursor++;
      return { token: this.text.slice(start, this.cursor), start, end: this.cursor };
    }
    this.cursor += this.text.startsWith("=>", start) ? 2 : 1;
    return { token: this.text.slice(start, this.cursor), start, end: this.cursor };
  }
}

export type DirectiveLocation = { kind: Kind; uri: string; start: number; end: number; conditional: boolean };

export function dartDirectives(text: string, locate?: (directive: DirectiveLocation) => void) {
  const lexer = new DartLexer(text);
  const directives: { kind: Kind; uri: string }[] = [];
  let partial = false;
  let head = lexer.token();
  while (head) {
    if (head.token === "@" || head.token === "#unsupported") { partial = true; break; }
    if (!["import", "export", "part", "library"].includes(head.token)) break;
    let kind = head.token as Kind | "library";
    let item = lexer.token();
    if (kind === "part" && item?.token === "of") { kind = "part_of"; item = lexer.token(); }
    const uris: string[] = [];
    let conditional = false;
    if (kind !== "library") {
      if (item?.token === "#string" && item.value !== undefined) uris.push(item.value);
      else partial = true; // Includes named `part of` and unsupported URI literals.
    }
    while (item && item.token !== ";" && item.token !== "#unsupported") {
      if (item.token === "if" && (kind === "import" || kind === "export")) {
        // An unreadable default URI must not make a retained alternative unconditional.
        conditional = true;
        item = lexer.token();
        if (item?.token !== "(") break;
        do { item = lexer.token(); } while (item && ![";", ")", "#unsupported"].includes(item.token));
        if (item?.token !== ")") break;
        item = lexer.token();
        if (item?.token !== "#string" || item.value === undefined) { partial = true; break; }
        uris.push(item.value);
      }
      item = lexer.token();
    }
    if (item?.token !== ";") { partial = true; break; }
    if (kind !== "library") for (const uri of uris) {
      directives.push({ kind, uri });
      locate?.({ kind, uri, start: head.start, end: item.end, conditional });
    }
    head = lexer.token();
  }
  return { directives, partial };
}
