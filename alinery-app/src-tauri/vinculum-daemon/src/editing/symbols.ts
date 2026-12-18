import Parser from "web-tree-sitter";
import runtimeWasm from "web-tree-sitter/tree-sitter.wasm" with { type: "file" };
import goWasm from "tree-sitter-wasms/out/tree-sitter-go.wasm" with { type: "file" };
import javascriptWasm from "tree-sitter-wasms/out/tree-sitter-javascript.wasm" with { type: "file" };
import pythonWasm from "tree-sitter-wasms/out/tree-sitter-python.wasm" with { type: "file" };
import rustWasm from "tree-sitter-wasms/out/tree-sitter-rust.wasm" with { type: "file" };
import tsxWasm from "tree-sitter-wasms/out/tree-sitter-tsx.wasm" with { type: "file" };
import typescriptWasm from "tree-sitter-wasms/out/tree-sitter-typescript.wasm" with { type: "file" };

export type Grammar = "typescript" | "tsx" | "javascript" | "rust" | "python" | "go";
export type SourceLanguage = Grammar | "markdown";

export type ExtractedSymbol = {
  kind: string;
  /** Dotted path, the text `ast_edit`'s `symbol` copies. */
  name: string;
  simpleName: string;
  depth: number;
  startLine: number;
  endLine: number;
  startIndex: number;
  endIndex: number;
  expandedStart: number;
  expandedEnd: number;
};

export type ParseResult = {
  symbols: ExtractedSymbol[];
  hadError: boolean;
  error?: { line: number; column: number };
};

type SyntaxNode = Parser.SyntaxNode;
type Language = Parser.Language;

const WASM: Record<Grammar, string> = {
  typescript: typescriptWasm,
  tsx: tsxWasm,
  javascript: javascriptWasm,
  rust: rustWasm,
  python: pythonWasm,
  go: goWasm,
};

const languages = new Map<Grammar, Language>();
let loading: Promise<void> | undefined;
let loaded = false;

/** True after a tree-sitter grammar has been loaded. Markdown outline never sets this. */
export function parsersLoaded(): boolean {
  return loaded;
}

export function languageOf(path: string): SourceLanguage | undefined {
  const base = path.split(/[/\\]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot) : "";
  switch (ext) {
    case ".ts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".rs":
      return "rust";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".md":
    case ".markdown":
      return "markdown";
    default:
      return undefined;
  }
}

async function loadWasm(path: string): Promise<Language> {
  try {
    return await Parser.Language.load(path);
  } catch {
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    return await Parser.Language.load(bytes);
  }
}

/** Lazy: `createOutlineTool()` and registry install must not call this. */
export function loadParsers(): Promise<void> {
  loading ??= (async () => {
    try {
      await Parser.init({ locateFile: () => runtimeWasm });
    } catch {
      const bytes = new Uint8Array(await Bun.file(runtimeWasm).arrayBuffer());
      await Parser.init({ wasmBinary: bytes });
    }
    for (const grammar of Object.keys(WASM) as Grammar[]) languages.set(grammar, await loadWasm(WASM[grammar]));
    loaded = true;
  })();
  return loading;
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*$/;

export function markdownSymbols(source: string): ExtractedSymbol[] {
  const lines = source.split("\n");
  const symbols: ExtractedSymbol[] = [];
  let offset = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const match = HEADING.exec(line);
    if (match) {
      const depth = match[1]!.length;
      const name = match[2] ?? "";
      symbols.push({
        kind: "heading",
        name,
        simpleName: name,
        depth,
        startLine: index + 1,
        endLine: index + 1,
        startIndex: offset,
        endIndex: offset + line.length,
        expandedStart: offset,
        expandedEnd: offset + line.length,
      });
    }
    offset += line.length + 1;
  }
  return symbols;
}

export function formatOutline(symbols: ExtractedSymbol[], depth: number): string {
  return symbols
    .filter((symbol) => symbol.depth <= depth)
    .map((symbol) => `${"  ".repeat(symbol.depth - 1)}${symbol.kind} ${symbol.name}  L${symbol.startLine}-L${symbol.endLine}`)
    .join("\n");
}

export function formatSymbolLine(symbol: ExtractedSymbol): string {
  return `${symbol.kind} ${symbol.name}  L${symbol.startLine}-L${symbol.endLine}`;
}

export async function parseSource(grammar: Grammar, source: string): Promise<ParseResult> {
  await loadParsers();
  const language = languages.get(grammar);
  if (!language) throw new Error(`unsupported language; use read`);
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse(source);
  try {
    const error = firstError(tree.rootNode);
    return {
      symbols: collect(grammar, tree.rootNode, source),
      hadError: error !== undefined,
      ...(error ? { error: { line: error.startPosition.row + 1, column: error.startPosition.column + 1 } } : {}),
    };
  } finally {
    tree.delete();
  }
}

function firstError(node: SyntaxNode): SyntaxNode | undefined {
  if (node.type === "ERROR" || node.isMissing) return node;
  for (const child of node.children) {
    const found = firstError(child);
    if (found) return found;
  }
  return undefined;
}

type Described = { kind: string; simpleName: string; name: string };

function fieldText(node: SyntaxNode, field: string): string {
  return node.childForFieldName(field)?.text ?? "";
}

function dotted(ancestors: string[], simple: string): string {
  return [...ancestors, simple].filter((part) => part !== "").join(".");
}

function constKeyword(node: SyntaxNode): string {
  return node.children.find((child) => child.type === "const" || child.type === "let" || child.type === "var")?.type ?? "";
}

function rustImplName(node: SyntaxNode): string {
  const traitName = fieldText(node, "trait").trim();
  const typeName = fieldText(node, "type").trim();
  return traitName ? `${traitName}.${typeName}` : typeName;
}

function goReceiver(node: SyntaxNode): string {
  const list = node.childForFieldName("receiver");
  const param = list?.namedChildren.find((child) => child.type === "parameter_declaration");
  const typeNode = param?.namedChildren.find((child) => child.type !== "identifier");
  return (typeNode?.text ?? "").replace(/^\*/, "").trim();
}

function describe(grammar: Grammar, node: SyntaxNode, ancestors: string[], insideImpl: boolean): Described | undefined {
  const simple = fieldText(node, "name");
  const named = (kind: string, name = simple): Described | undefined => (name ? { kind, simpleName: name, name: dotted(ancestors, name) } : undefined);
  if (grammar === "typescript" || grammar === "tsx" || grammar === "javascript") {
    if (node.type === "function_declaration") return named("function");
    if (node.type === "method_definition") return named("method");
    if (node.type === "class_declaration") return named("class");
    if ((grammar === "typescript" || grammar === "tsx") && node.type === "interface_declaration") return named("interface");
    if ((grammar === "typescript" || grammar === "tsx") && node.type === "type_alias_declaration") return named("type");
    if ((grammar === "typescript" || grammar === "tsx") && node.type === "enum_declaration") return named("enum");
    if (grammar === "typescript" && node.type === "internal_module") return named("module");
    return undefined;
  }
  if (grammar === "rust") {
    if (node.type === "function_item") return named(insideImpl ? "method" : "function");
    if (node.type === "struct_item") return named("struct");
    if (node.type === "enum_item") return named("enum");
    if (node.type === "trait_item") return named("trait");
    if (node.type === "type_item") return named("type");
    if (node.type === "const_item") return named("const");
    if (node.type === "mod_item") return named("module");
    if (node.type === "impl_item") {
      const name = rustImplName(node);
      return name ? { kind: "impl", simpleName: name, name: dotted(ancestors, name) } : undefined;
    }
    return undefined;
  }
  if (grammar === "python") {
    if (node.type === "function_definition") return named(insideClass(node) ? "method" : "function");
    if (node.type === "class_definition") return named("class");
    return undefined;
  }
  if (node.type === "function_declaration") return named("function");
  if (node.type === "method_declaration") {
    const recv = goReceiver(node);
    return simple ? { kind: "method", simpleName: simple, name: recv ? `${recv}.${simple}` : simple } : undefined;
  }
  if (node.type === "type_spec") {
    const typeNode = node.childForFieldName("type");
    if (typeNode?.type === "struct_type") return named("struct");
    if (typeNode?.type === "interface_type") return named("interface");
    return undefined;
  }
  if (node.type === "const_spec") return named("const");
  return undefined;
}

function insideClass(node: SyntaxNode): boolean {
  let current = node.parent;
  while (current) {
    if (current.type === "class_definition") return true;
    current = current.parent;
  }
  return false;
}

function declarationChild(node: SyntaxNode): SyntaxNode | undefined {
  return node.children.find((child) => child.isNamed && child.type !== "decorator" && child.type !== "comment");
}

// These grammars do not name every doc comment `comment` or every attribute `decorator`.
const ATTACHABLE = new Set(["comment", "line_comment", "block_comment", "decorator", "attribute_item"]);

function attachable(node: SyntaxNode): boolean {
  if (ATTACHABLE.has(node.type)) return true;
  return node.type === "ERROR" && (node.text.trimStart().startsWith("@") || node.children.some((child) => child.type === "decorator"));
}

function blankBetween(source: string, from: number, to: number): boolean {
  return source.slice(from, to).split("\n").slice(1, -1).some((line) => line.trim() === "");
}

function expandLeading(source: string, node: SyntaxNode, skip: boolean): { start: number; end: number } {
  let start = node.startIndex;
  const end = node.endIndex;
  if (skip) return { start, end };
  let previous = node.previousSibling;
  let boundary = start;
  while (previous && attachable(previous)) {
    if (blankBetween(source, previous.endIndex, boundary)) break;
    start = previous.startIndex;
    boundary = previous.startIndex;
    previous = previous.previousSibling;
  }
  return { start, end };
}

function collect(grammar: Grammar, root: SyntaxNode, source: string): ExtractedSymbol[] {
  const symbols: ExtractedSymbol[] = [];
  const visit = (node: SyntaxNode, depth: number, ancestors: string[], insideImpl: boolean) => {
    if (node.type === "export_statement" || node.type === "decorated_definition") {
      const inner = declarationChild(node);
      if (inner) absorb(inner, node, depth, ancestors, insideImpl, node.type === "decorated_definition");
      return;
    }
    if (node.type === "lexical_declaration") {
      if (constKeyword(node) === "const") recordConsts(node, node, depth, ancestors, insideImpl, false);
      return;
    }
    const described = describe(grammar, node, ancestors, insideImpl || node.type === "impl_item");
    if (!described) {
      for (const child of node.children) visit(child, depth, ancestors, insideImpl);
      return;
    }
    const nextImpl = insideImpl || node.type === "impl_item";
    push(described, node, depth, false);
    for (const child of node.children) visit(child, depth + 1, [...ancestors, described.simpleName], nextImpl);
  };
  const push = (described: Described, node: SyntaxNode, depth: number, skipSiblings: boolean) => {
    const expanded = expandLeading(source, node, skipSiblings);
    symbols.push({
      kind: described.kind,
      name: described.name,
      simpleName: described.simpleName,
      depth,
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      startIndex: node.startIndex,
      endIndex: node.endIndex,
      expandedStart: expanded.start,
      expandedEnd: expanded.end,
    });
  };
  const absorb = (inner: SyntaxNode, wrapper: SyntaxNode, depth: number, ancestors: string[], insideImpl: boolean, skipSiblings: boolean) => {
    if (inner.type === "decorated_definition") {
      const nested = declarationChild(inner);
      if (nested) absorb(nested, wrapper, depth, ancestors, insideImpl, true);
      return;
    }
    if (inner.type === "lexical_declaration") {
      if (constKeyword(inner) === "const") recordConsts(inner, wrapper, depth, ancestors, insideImpl, skipSiblings);
      return;
    }
    const described = describe(grammar, inner, ancestors, insideImpl || inner.type === "impl_item");
    if (!described) {
      visit(inner, depth, ancestors, insideImpl);
      return;
    }
    push(described, wrapper, depth, skipSiblings);
    const nextImpl = insideImpl || inner.type === "impl_item";
    for (const child of inner.children) visit(child, depth + 1, [...ancestors, described.simpleName], nextImpl);
  };
  const recordConsts = (node: SyntaxNode, wrapper: SyntaxNode, depth: number, ancestors: string[], insideImpl: boolean, skipSiblings: boolean) => {
    const decls = node.children.filter((child) => child.type === "variable_declarator");
    for (const decl of decls) {
      const simple = fieldText(decl, "name");
      if (!simple) continue;
      const described = { kind: "const", simpleName: simple, name: dotted(ancestors, simple) };
      const rangeNode = decls.length === 1 ? wrapper : decl;
      push(described, rangeNode, depth, skipSiblings);
      for (const child of decl.children) visit(child, depth + 1, [...ancestors, simple], insideImpl);
    }
  };
  visit(root, 1, [], false);
  return symbols;
}
