/// <reference types="node" />
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Read from disk: vitest blanks CSS imports, `?raw` included.
const css = readFileSync(resolve(import.meta.dirname, '../global.css'), 'utf8');
const indexHtml = readFileSync(resolve(import.meta.dirname, '../../index.html'), 'utf8');

/** `--color-x: #hex` pairs inside the first block that starts with `opener`. */
function colors(opener: RegExp): Record<string, string> {
  const start = css.search(opener);
  if (start < 0) throw new Error(`no block ${opener}`);
  const body = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2].toLowerCase()]));
}

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const light = { ...colors(/@theme static \{/), ...colors(/@theme \{/) };
const dark = { ...light, ...colors(/\.dark \{/) };

const PAIRS: [string, string, number][] = [
  ['foreground', 'background', 4.5], ['foreground', 'card', 4.5],
  ['muted-foreground', 'card', 4.5], ['muted-foreground', 'background', 4.5],
  ['primary-foreground', 'primary', 4.5], ['brand-foreground', 'card', 4.5],
  ['accent-foreground', 'accent', 4.5], ['foreground', 'accent', 4.5],
  ['input', 'card', 3], ['ring', 'card', 3], ['destructive', 'card', 4.5],
  // Status text also sits on the selected-row tint and the hover ground.
  ...(['draft', 'active', 'inactive', 'blocked', 'retired'] as const).flatMap((s): [string, string, number][] =>
    ['card', 'accent', 'hover'].map((bg): [string, string, number] => [`status-${s}`, bg, 4.5])),
];

describe.each([['light', light], ['dark', dark]] as const)('%s tokens', (_name, t) => {
  test.each(PAIRS)('%s on %s ≥ %s:1', (fg, bg, min) => {
    expect(t[fg], `--color-${fg}`).toBeDefined();
    expect(t[bg], `--color-${bg}`).toBeDefined();
    expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(min);
  });
});

test('nothing is loaded from a font CDN', () => {
  expect(indexHtml).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  expect(css).not.toMatch(/https?:\/\//);
});

test('global.css braces balance (vitest skips CSS, so a syntax slip only shows in the build)', () => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  expect(stripped.split('{').length).toBe(stripped.split('}').length);
});
