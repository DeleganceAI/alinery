import { expect, test } from "bun:test";
import { formatLine, lineTag, parseAnchor, splitLines } from "./hashline.ts";

test("pinned FNV-1a vectors", () => {
  expect(lineTag("")).toBe("tfp");
  expect(lineTag("hello")).toBe("icr");
  expect(lineTag("hello   ")).toBe("icr");
  expect(lineTag("hello\r")).toBe("icr");
  expect(lineTag("café")).toBe("mkp");
  expect(lineTag("函数")).toBe("vdz");
});

test("trailing whitespace and a trailing CR do not change the tag, and an empty or unicode line is stable", () => {
  expect(lineTag("hello\t  ")).toBe(lineTag("hello"));
  expect(lineTag("hello\r")).toBe(lineTag("hello"));
  expect(lineTag("café\r")).toBe(lineTag("café"));
  expect(lineTag("")).toBe(lineTag("   "));
  expect(lineTag("函数")).toBe(lineTag("函数\t"));
  expect(lineTag("hello")).not.toBe(lineTag("hello!"));
});

test("the tag does not cover the line number", () => {
  expect(formatLine(1, "hello")).toBe("1#icr|hello");
  expect(formatLine(42, "hello")).toBe("42#icr|hello");
  expect(formatLine(2, "hello   ")).toBe("2#icr|hello   ");
});

test("splitLines keeps a trailing empty line and treats a lone newline as one empty line", () => {
  expect(splitLines("")).toEqual([]);
  expect(splitLines("\n")).toEqual([""]);
  expect(splitLines("a\n")).toEqual(["a", ""]);
  expect(splitLines("a\nb")).toEqual(["a", "b"]);
});

test("parseAnchor accepts a line anchor and the exact top token, and rejects the rest", () => {
  expect(parseAnchor("1#icr")).toEqual({ kind: "line", line: 1, tag: "icr" });
  expect(parseAnchor("12#tfp")).toEqual({ kind: "line", line: 12, tag: "tfp" });
  expect(parseAnchor("0")).toEqual({ kind: "top" });
  for (const value of ["01#abc", "0#hhh", "1#ABC", "1#ab", "1#abcd", "1#abC", "#abc", "abc", "1#", "00", "0#icr", "1#icR"]) {
    expect(parseAnchor(value)).toEqual({ kind: "error" });
  }
});
