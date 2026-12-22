import { createHash } from "node:crypto";
import { DartLexer, type DartToken } from "./dart.js";
import type { SourceRange } from "./inventory.js";

const tokenLimit = 16_000;
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const classModifiers = new Set(["abstract", "base", "final", "interface", "sealed", "mixin", "augment"]);
const widgetBases = ["StatelessWidget", "StatefulWidget", "State", "InheritedWidget"];
const flutterLibraries = new Set(["package:flutter/material.dart", "package:flutter/widgets.dart", "package:flutter/cupertino.dart"]);
const extensionBases = new Map([["package:flutter_riverpod/flutter_riverpod.dart", "ConsumerWidget"], ["package:flutter_hooks/flutter_hooks.dart", "HookWidget"]]);
const branchTokens = new Set(["if", "switch", "for", "while"]);
type Class = { anchor: string; range: SourceRange; widget: boolean; repository: boolean; concrete: boolean; forwarding: boolean };
type Function = { anchor: string; range: SourceRange; hash?: string; tokens: number; branches: number; arithmetic: number;
  constructors: number; widget: boolean; build: boolean };
export type Measurements = { status: "measured" | "partial"; classes: Class[]; functions: Function[] };

function tokenize(text: string) {
  const tokens: DartToken[] = [];
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  const closing: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const lexer = new DartLexer(text);
  for (let token = lexer.token(); token; token = lexer.token()) {
    if (token.token === "#unsupported" || tokens.length >= tokenLimit) return;
    if (["(", "[", "{"].includes(token.token)) stack.push(tokens.length);
    if (Object.hasOwn(closing, token.token)) {
      const start = stack.pop();
      if (start === undefined || tokens[start].token !== closing[token.token]) return;
      pairs.set(start, tokens.length);
    }
    tokens.push(token);
  }
  if (!stack.length) return { tokens, pairs };
}

// Scans declaration-level siblings only. Delimiter pairs skip parameters, field
// literals, callbacks and bodies without treating their inner statements as declarations.
export function measure(text: string, line: (offset: number) => number, duplicateMinimum: number): Measurements {
  const result: Measurements = { status: "measured", classes: [], functions: [] };
  const parsed = tokenize(text);
  if (!parsed) return { ...result, status: "partial" };
  const { tokens, pairs } = parsed;
  const at = (index: number) => tokens[index]?.token ?? "";
  const range = (start: number, end: number) => ({ startLine: line(tokens[start].start), endLine: line(tokens[end].end - 1) });
  const imports: { prefix: string; bases: Set<string> }[] = [];
  const localTypes = new Set<string>();
  type Header = { name: string; start: number; brace: number; close: number; concrete: boolean; mixin: boolean };
  const classes: Header[] = [];

  function startOfDeclaration(index: number) {
    while (at(index) === "@" && identifier.test(at(index + 1))) {
      index += 2;
      while (at(index) === "." && identifier.test(at(index + 1))) index += 2;
      if (at(index) === "(") index = pairs.get(index)! + 1;
    }
    return index;
  }

  function callableName(before: number, first: number) {
    if (at(before) !== ">") return before;
    let depth = 0;
    for (let i = before; i >= first; i--) {
      if (at(i) === ">") depth++;
      if (at(i) === "<" && --depth === 0) return i - 1;
    }
    return before;
  }

  function scan(start: number, limit: number, owner?: { name: string; widget: boolean }) {
    let members = 0, forwards = 0;
    for (let cursor = start; cursor < limit;) {
      const first = startOfDeclaration(cursor);
      cursor = first + 1;
      if (first >= limit) break;
      const head = at(first);
      let classIndex = first;
      while (classModifiers.has(at(classIndex))) classIndex++;
      let parameters: number | undefined, getter: number | undefined;
      let arrow = false, assignment = false, skippedSyntax = false;
      let end = first;
      while (end < limit) {
        const token = at(end);
        if (token === ";" || (token === "{" && !assignment && !arrow)) break;
        if (token === "=") assignment = true;
        if (token === "=>") arrow = true;
        if (token === "(" && parameters === undefined && !assignment && !arrow) parameters = end;
        if (token === "get" && identifier.test(at(end + 1)) && !assignment && !arrow) getter = end;
        end = (pairs.get(end) ?? end) + 1;
      }
      if (end >= limit) { result.status = "partial"; break; }
      const close = pairs.get(end) ?? end;
      cursor = close + 1;
      members++;
      if (!owner && at(classIndex) === "class" && identifier.test(at(classIndex + 1)) && at(end) === "{") {
        const name = at(classIndex + 1);
        localTypes.add(name);
        classes.push({ name, start: first, brace: end, close,
          concrete: !["abstract", "sealed"].some(value => tokens.slice(first, classIndex).some(token => token.token === value)),
          mixin: at(classIndex - 1) === "mixin" });
      } else if (!owner && head === "import") {
        const uri = tokens[first + 1]?.value ?? "";
        const bases = flutterLibraries.has(uri) ? new Set(widgetBases) : new Set<string>();
        const extra = extensionBases.get(uri);
        if (extra) bases.add(extra);
        if (!bases.size) continue;
        let prefix = "";
        for (let i = first + 2; i < end; i++) {
          if (at(i) === "if") { bases.clear(); break; }
          if (at(i) === "as") prefix = at(++i);
          if (at(i) === "show" || at(i) === "hide") {
            const show = at(i) === "show";
            const names = new Set<string>();
            while (++i < end && !["show", "hide"].includes(at(i))) names.add(at(i));
            i--;
            for (const base of bases) if (names.has(base) !== show) bases.delete(base);
          }
        }
        imports.push({ prefix, bases });
      } else if (!owner && head === "enum" && identifier.test(at(first + 1)) && end === first + 2 && at(end) === "{") {
        // A plain enum contains constants, not callable declarations. Keep
        // enhanced enums (constructors, members, or complex headers) partial.
        const values = tokens.slice(end + 1, close);
        skippedSyntax = !values.length || !values.every((token, index) => index % 2 === 0 ? identifier.test(token.token) : token.token === ",");
      } else if (["class", "mixin", "extension", "enum"].includes(head) || at(classIndex) === "class") {
        skippedSyntax = at(end) === "{";
      } else if (!["import", "export", "part", "library", "typedef"].includes(head) && (parameters !== undefined || getter !== undefined)) {
        const nameAt = parameters === undefined ? getter! + 1 : callableName(parameters - 1, first);
        let body = parameters === undefined ? nameAt + 1 : pairs.get(parameters)! + 1;
        if (["async", "sync"].includes(at(body))) body++;
        if (at(body) === "*") body++;
        const name = at(nameAt);
        const constructor = owner && (name === owner.name || (at(nameAt - 1) === "." && at(nameAt - 2) === owner.name));
        if (identifier.test(name) && ["{", "=>"].includes(at(body)) && !constructor) {
          const bodyEnd = at(body) === "{" ? pairs.get(body)! : end;
          const qualifier = ["get", "set"].includes(at(nameAt - 1)) ? at(nameAt - 1) + " " : "";
          const fn = functionBody(body, bodyEnd, owner, qualifier + name, first);
          if (fn.forwarding) forwards++;
          result.functions.push(fn.measurement);
        } else if ((at(end) === "{" || (arrow && !assignment)) && !constructor) skippedSyntax = true;
      } else if (at(end) === "{") skippedSyntax = true;
      if (skippedSyntax) result.status = "partial";
    }
    return members === 1 && forwards === 1;
  }

  function functionBody(body: number, end: number, owner: { name: string; widget: boolean } | undefined, name: string, first: number) {
    const size = end - body - 1;
    let branches = 0, arithmetic = 0, constructors = 0;
    for (let i = body + 1; i < end; i++) {
      const token = at(i);
      if (branchTokens.has(token) && at(i + 1) === "(") branches++;
      if (["+", "-", "*", "/", "%"].includes(token) && token !== at(i + 1) && token !== at(i - 1)) arithmetic++;
      if (/^[A-Z][A-Za-z0-9_]*$/.test(token) && at(i + 1) === "(") constructors++;
    }
    // Keep only a private digest of nontrivial, exactly matching lexical bodies.
    const hash = size >= duplicateMinimum && branches > 0 ? createHash("sha256").update(JSON.stringify(tokens.slice(body + 1, end)
      .map(token => token.token === "#string" ? text.slice(token.start, token.end) : token.token))).digest("hex") : undefined;
    const forwarding = at(body) === "=>" && identifier.test(at(body + 1)) && !["this", "super"].includes(at(body + 1)) && at(body + 2) === "." &&
      identifier.test(at(body + 3)) && at(body + 4) === "(" && pairs.get(body + 4) === end - 1 &&
      tokens.slice(body + 5, end - 1).every((token, index) => index % 2 === 0 ? identifier.test(token.token) : token.token === ",");
    return { forwarding, measurement: { anchor: JSON.stringify([owner?.name ?? "", name]), range: range(first, end),
      tokens: size, hash, branches, arithmetic, constructors, widget: owner?.widget === true, build: name === "build" } };
  }

  scan(0, tokens.length);
  for (const header of classes) {
    let depth = 0, widget = false, repository = false, implementsTypes = false;
    for (let i = header.start; i < header.brace; i++) {
      const token = at(i);
      if (token === "<") depth++;
      if (token === ">") depth--;
      if (depth !== 0) continue;
      const prefix = at(i + 2) === "." ? at(i + 1) : "";
      const base = at(prefix ? i + 3 : i + 1);
      if (token === "extends") widget = imports.some(entry => entry.prefix === prefix && entry.bases.has(base)) &&
        (prefix !== "" || !localTypes.has(base));
      if (token === "implements") implementsTypes = true;
      if (implementsTypes && (token === "implements" || token === ",") && base.endsWith("Repository")) repository = header.concrete;
    }
    const forwarding = scan(header.brace + 1, header.close, { name: header.name, widget });
    result.classes.push({ anchor: header.name, range: range(header.start, header.close), widget, repository, concrete: header.concrete && !header.mixin,
      forwarding: forwarding && header.concrete && !header.mixin && !widget });
  }
  return result;
}