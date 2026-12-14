import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { fe } from '../../functions/src/mdm/errors.js';

describe('fe (message codes, i18n groundwork)', () => {
  test('fills the template and returns it with its parameters', () => {
    expect(fe('files', 'invalid', 'At most {max} files per request', { max: 5 })).toEqual({
      field: 'files', code: 'invalid', message: 'At most 5 files per request', template: 'At most {max} files per request', params: { max: 5 },
    });
  });
  test('a message without parameters is its own template', () => {
    expect(fe(null, 'invalid', 'No such file')).toEqual({ field: null, code: 'invalid', message: 'No such file', template: 'No such file', params: {} });
  });
  test('no Function builds a field error from an interpolated string', () => {
    const dir = new URL('../../functions/src/', import.meta.url);
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
    const bad = files.flatMap((f) => [...readFileSync(join(dir.pathname.replace(/^\/(\w:)/, '$1'), f), 'utf-8')
      .matchAll(/\bfe\([^;]*?`[^`]*\$\{/g)].map((m) => `${f}: ${m[0].slice(0, 80)}`));
    expect(bad).toEqual([]);
  });
});
