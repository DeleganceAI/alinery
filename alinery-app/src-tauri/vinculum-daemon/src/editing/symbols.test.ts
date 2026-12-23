import { expect, test } from "bun:test";
import { formatOutline, markdownSymbols, parseSource } from "./symbols.ts";

const fixtures = {
  typescript: {
    source: `export function greet(name: string) { return name; }
export class Server {
  handle(x: number) { return x; }
  nested() { function inner() {} }
}
export interface Box { n: number }
export type Id = string;
export enum Color { Red }
export const answer = 1;
export const arrow = () => 1;
namespace Foo { export function inner() {} }
let skipped = 1;
`,
    depth3: `function greet  L1-L1
class Server  L2-L5
  method Server.handle  L3-L3
  method Server.nested  L4-L4
    function Server.nested.inner  L4-L4
interface Box  L6-L6
type Id  L7-L7
enum Color  L8-L8
const answer  L9-L9
const arrow  L10-L10
module Foo  L11-L11
  function Foo.inner  L11-L11`,
    depth2: `function greet  L1-L1
class Server  L2-L5
  method Server.handle  L3-L3
  method Server.nested  L4-L4
interface Box  L6-L6
type Id  L7-L7
enum Color  L8-L8
const answer  L9-L9
const arrow  L10-L10
module Foo  L11-L11
  function Foo.inner  L11-L11`,
  },
  tsx: {
    source: `export function Widget() { return <div/>; }
export class View { render() { return null; } }
`,
    outline: `function Widget  L1-L1
class View  L2-L2
  method View.render  L2-L2`,
  },
  javascript: {
    source: `export function greet() { return 1; }
export class Server { handle() { return 1; } }
export const answer = 1;
let skipped = 1;
`,
    outline: `function greet  L1-L1
class Server  L2-L2
  method Server.handle  L2-L2
const answer  L3-L3`,
  },
  rust: {
    source: `pub fn top() {}
pub struct Server { n: i32 }
pub enum Color { Red }
pub trait Run { fn go(&self); }
pub type Id = String;
pub const N: i32 = 1;
pub mod child { pub fn inner() {} }
impl Server {
  pub fn handle(&self) {}
  pub fn associated() {}
}
impl Run for Server {
  fn go(&self) {}
}
`,
    outline: `function top  L1-L1
struct Server  L2-L2
enum Color  L3-L3
trait Run  L4-L4
type Id  L5-L5
const N  L6-L6
module child  L7-L7
  function child.inner  L7-L7
impl Server  L8-L11
  method Server.handle  L9-L9
  method Server.associated  L10-L10
impl Run.Server  L12-L14
  method Run.Server.go  L13-L13`,
  },
  python: {
    source: `def greet():
    return 1

class Server:
    def handle(self):
        return 1

@decorator
def wrapped():
    return 1

@decorator
class Wrapped:
    def method(self):
        pass
`,
    outline: `function greet  L1-L2
class Server  L4-L6
  method Server.handle  L5-L6
function wrapped  L8-L10
class Wrapped  L12-L15
  method Wrapped.method  L14-L15`,
  },
  go: {
    source: `func Top() {}
func (s *Server) Handle() {}
func (s Server) Value() {}
type Server struct { N int }
type Box interface { M() }
const Answer = 1
var skipped = 1
`,
    outline: `function Top  L1-L1
method Server.Handle  L2-L2
method Server.Value  L3-L3
struct Server  L4-L4
interface Box  L5-L5
const Answer  L6-L6`,
  },
} as const;

test("one fixture per tree-sitter language, nested symbols, and depth 2 omits deeper symbols", async () => {
  for (const [language, fixture] of Object.entries(fixtures)) {
    const parsed = await parseSource(language as keyof typeof fixtures, fixture.source);
    expect(parsed.hadError).toBe(false);
    const full = "depth3" in fixture ? fixture.depth3 : fixture.outline;
    expect(formatOutline(parsed.symbols, 3)).toBe(full);
  }
  const ts = await parseSource("typescript", fixtures.typescript.source);
  expect(formatOutline(ts.symbols, 2)).toBe(fixtures.typescript.depth2);
  expect(formatOutline(ts.symbols, 2)).not.toContain("Server.nested.inner");
});

test("markdown headings come from the ATX regex, and a level-3 heading is omitted at depth 2", () => {
  const source = "# Title\n\n## Sub\n\n### Deep\n\n# Title #\n";
  const symbols = markdownSymbols(source);
  expect(formatOutline(symbols, 2)).toBe("heading Title  L1-L1\n  heading Sub  L3-L3\nheading Title  L7-L7");
  expect(formatOutline(symbols, 3)).toContain("heading Deep  L5-L5");
  expect(formatOutline(symbols, 2)).not.toContain("Deep");
});
