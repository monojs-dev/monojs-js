import { describe, expect, it } from 'vitest';
import { MonoJS } from '../monojs';

/**
 * Regression: string and template literals must keep their leading characters
 * even when they contain escape sequences. The tokenizer used to compute the
 * token start as `end - value.length - 2`, which is wrong once escapes shorten
 * the decoded value — trimming the head of the token (e.g. `UPDATE` → `TE`).
 */
function stringConsts(src: string): string[] {
  const bundle = new MonoJS().compileBundle(src, { path: 'r.js' });
  return (bundle.constants ?? [])
    .filter((c: any) => c.type === 'string')
    .map((c: any) => c.value);
}

describe('literal token starts', () => {
  it('template without escapes keeps the head', () => {
    expect(stringConsts('const a = `UPDATE tail`;')).toContain('UPDATE tail');
  });

  it('template with an escape keeps the head', () => {
    expect(stringConsts('const a = `UPDATE\\t tail`;')).toContain('UPDATE\t tail');
  });

  it('template with a newline escape keeps the head', () => {
    expect(stringConsts('const a = `SELECT 1\\nFROM t`;')).toContain('SELECT 1\nFROM t');
  });

  it('string literal with an escape keeps its decoded value', () => {
    const out = new MonoJS().evaluate('"UPDATE\\ttail"');
    expect(out).toBe('UPDATE\ttail');
  });

  it('multi-statement SQL built as a template is intact (token-level)', () => {
    const sql =
      'UPDATE my.items SET geom = CASE\n' +
      "  WHEN lon IS NULL OR lon !~ '^[-+]?[0-9]*.?[0-9]+$' THEN NULL\n" +
      'END';
    const src = '`' + sql.replace(/\\/g, '\\\\') + '`';
    expect(stringConsts('const a = ' + src + ';')).toContain(sql);
  });
});
