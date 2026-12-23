import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { TokenUsage } from './types.ts';

export interface SqliteTurnSummary {
  entry_id: number;
  kind: string;
  role: string;
  stop_reason?: string;
  usage: TokenUsage;
  tool_calls: string[];
  tool_errors: number;
  text_preview: string;
}

export interface SqliteSessionReport {
  sqlite_path: string;
  entries_count: number;
  compactions: number;
  turns: SqliteTurnSummary[];
  totals: TokenUsage;
  tool_calls: Record<string, number>;
  tool_errors: number;
}

const posNum = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Read a `.pi.sqlite` session journal directly via Node 22's built-in `node:sqlite`
 * (`readOnly: true`, `immutable=1` when no active WAL/journal exists), matching
 * `vinculum-daemon/src/domain/history.ts:withRetained`.
 */
export function extractSqliteSessionReport(sqlitePath: string): SqliteSessionReport {
  if (!existsSync(sqlitePath)) {
    return {
      sqlite_path: sqlitePath,
      entries_count: 0,
      compactions: 0,
      turns: [],
      totals: { input: 0, cache_read: 0, cache_write: 0, output: 0, reasoning: 0 },
      tool_calls: {},
      tool_errors: 0,
    };
  }

  const url = pathToFileURL(sqlitePath);
  if (!existsSync(`${sqlitePath}-wal`) && !existsSync(`${sqlitePath}-journal`)) {
    url.searchParams.set('immutable', '1');
  }

  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    const rows = db
      .prepare('SELECT id, record FROM entries ORDER BY id ASC')
      .all() as { id: number; record: string }[];

    const turns: SqliteTurnSummary[] = [];
    const totals: TokenUsage = { input: 0, cache_read: 0, cache_write: 0, output: 0, reasoning: 0 };
    const toolCalls: Record<string, number> = {};
    let compactions = 0;
    let totalToolErrors = 0;

    for (const row of rows) {
      let rec: { kind?: string; model?: unknown[] };
      try {
        rec = JSON.parse(String(row.record)) as { kind?: string; model?: unknown[] };
      } catch {
        continue;
      }
      const kind = String(rec.kind ?? '');
      if (kind === 'pi.compaction') compactions += 1;
      if (!Array.isArray(rec.model)) continue;

      for (const rawMsg of rec.model) {
        const msg = rawMsg as {
          role?: string;
          stopReason?: string;
          isError?: boolean;
          toolName?: string;
          usage?: Record<string, unknown>;
          content?: unknown;
        };
        if (msg.role === 'toolResult') {
          if (msg.isError) totalToolErrors += 1;
          continue;
        }
        if (msg.role !== 'assistant') continue;

        const u = msg.usage ?? {};
        const turnUsage: TokenUsage = {
          input: posNum(u.input),
          cache_read: posNum(u.cacheRead),
          cache_write: posNum(u.cacheWrite),
          output: posNum(u.output),
          reasoning: posNum(u.reasoning),
        };
        totals.input += turnUsage.input;
        totals.cache_read += turnUsage.cache_read;
        totals.cache_write += turnUsage.cache_write;
        totals.output += turnUsage.output;
        totals.reasoning += turnUsage.reasoning;

        const called: string[] = [];
        const texts: string[] = [];
        if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            const p = part as { type?: string; name?: string; text?: string };
            if (p.type === 'toolCall' && typeof p.name === 'string') {
              called.push(p.name);
              toolCalls[p.name] = (toolCalls[p.name] ?? 0) + 1;
            } else if (p.type === 'text' && typeof p.text === 'string') {
              texts.push(p.text);
            }
          }
        }

        turns.push({
          entry_id: Number(row.id),
          kind,
          role: 'assistant',
          stop_reason: typeof msg.stopReason === 'string' ? msg.stopReason : undefined,
          usage: turnUsage,
          tool_calls: called,
          tool_errors: 0,
          text_preview: texts.join(' ').slice(0, 240),
        });
      }
    }

    return {
      sqlite_path: sqlitePath,
      entries_count: rows.length,
      compactions,
      turns,
      totals,
      tool_calls: toolCalls,
      tool_errors: totalToolErrors,
    };
  } finally {
    db.close();
  }
}
