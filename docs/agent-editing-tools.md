# Agent editing tools

Vinculum's `read` and `edit` tool names do not change. The ticket's `agent.editor` is the key `defaults.editor` in `<repo>/.alinery/config.toml` `[defaults]`, overriding `app.toml` `[global.defaults]`. `codingExtension()` reads it once at install, through `readLaunchEditor` next to `readLaunchThinking`. The values are `"hashline"` and `"replace"`. Absent, blank, and any other string are `"replace"`. The default is `"replace"`, which is today's behaviour and the schemas for `read`, `edit`, `write`, and `bash`. This change does not flip the default. Settings → Agents → Session defaults writes the same key, for this repository or every repository. A session keeps the tools it was installed with.

## Anchors

Anchors are `n#h`, taken from `read` and `edit` output only. They are not invented and not copied into file content. The tag is 3 base-36 characters: FNV-1a of the line with trailing whitespace removed, modulo 36^3. The tools store nothing.

## outline and ast_edit

`outline` and `ast_edit` are installed in both modes. Languages are TypeScript, TSX, JavaScript, Rust, Python, and Go, plus markdown ATX headings by regex. Anything else is `unsupported language; use read`. Pattern rewrite across files is not this tool; `bash` with `ast-grep` remains that route.

## Benchmark

`scripts/editing-benchmark.ts` does not call a model. It generates three files of exactly 300, 2000, and 8000 lines. Each line is `line ${i}` with a trailing newline, from that formula, not from `Math.random` and not from the product tree. `scripts/editing-benchmark-tasks.json` records the same four operations for both modes: replace the unique line `line 10`, insert a line after line 1, delete line 2, and one stale call. Replace mode uses `oldText` / `newText`. Hashline mode computes anchors from the generated file with `lineTag`; the stale call uses tag `000` on a real line. The script applies them through `codingTools("replace")` and `codingTools("hashline")` against temp files.

A real run printed:

```
size=300 mode=replace failed_edit_rate=0.25 argument_tokens_per_successful_edit=22.666666666666668 tool_calls=4
size=300 mode=hashline failed_edit_rate=0.25 argument_tokens_per_successful_edit=23.333333333333332 tool_calls=4
size=2000 mode=replace failed_edit_rate=0.25 argument_tokens_per_successful_edit=22.666666666666668 tool_calls=4
size=2000 mode=hashline failed_edit_rate=0.25 argument_tokens_per_successful_edit=23.333333333333332 tool_calls=4
size=8000 mode=replace failed_edit_rate=0.25 argument_tokens_per_successful_edit=22.666666666666668 tool_calls=4
size=8000 mode=hashline failed_edit_rate=0.25 argument_tokens_per_successful_edit=23.333333333333332 tool_calls=4
```

Both modes fail one of the four calls, so the failed rate is 0.25 in both. Hashline's argument-token count on the successful calls is not lower. These numbers do not show an improvement. `scripts/editing-benchmark-live.ts` prints the same task prompts for a person to send to a model when `ALINERY_EDITING_BENCHMARK_LIVE=1`; otherwise it prints usage and exits 0. It is manual and is not a CI result. Neither script is in `scripts/check.sh`.
