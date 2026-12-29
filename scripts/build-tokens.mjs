// Copies the few Primer values the pages use into src/screens/ui/tokens.ts, so nothing is read from node_modules at run time.
// Run it again after updating @primer/primitives: node scripts/build-tokens.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = new URL('../node_modules/@primer/', import.meta.url);
const css = readFileSync(new URL('primitives/dist/css/functional/themes/light.css', root), 'utf8');
const primer = (name) => { const v = css.match(new RegExp(`--${name}: ([^;]+);`))?.[1]; if (!v) throw new Error(`Primer has no ${name}`); return v.startsWith('var(--') ? primer(v.slice(6, -1)) : v; };
const tokens = {
  fg: primer('fgColor-default'), 'fg-muted': primer('fgColor-muted'), 'fg-on-emphasis': primer('fgColor-onEmphasis'),
  bg: primer('bgColor-default'), 'bg-subtle': primer('bgColor-muted'), 'bg-inset': primer('bgColor-inset'),
  border: primer('borderColor-default'), 'border-muted': primer('borderColor-muted'), 'border-strong': primer('borderColor-neutral-emphasis'),
  // The kit's own green, so these pages do not pass for someone else's product.
  accent: '#0f5c46', 'accent-fg': '#0f5c46',
  'success-fg': primer('fgColor-success'), 'success-bg': primer('bgColor-success-muted'), 'danger-fg': primer('fgColor-danger'), 'danger-bg': primer('bgColor-danger-muted'),
  'attention-fg': primer('fgColor-attention'), 'attention-bg': primer('bgColor-attention-muted'), 'neutral-bg': primer('bgColor-neutral-muted'),
  'space-1': '4px', 'space-2': '8px', 'space-3': '12px', 'space-4': '16px', 'space-5': '24px', 'space-6': '32px',
  'radius-1': '6px', 'radius-2': '8px', 'text-sm': '14px', 'text-md': '16px', 'text-lg': '20px', 'text-xl': '26px', font: 'system-ui, -apple-system, "Segoe UI", sans-serif',
};
const octicons = require('@primer/octicons');
const icons = Object.fromEntries(['check', 'x', 'dot-fill', 'alert', 'clock', 'shield', 'link-external'].map((n) => [n, octicons[n].heights[16].path]));
const version = (p) => JSON.parse(readFileSync(new URL(`${p}/package.json`, root), 'utf8')).version;
writeFileSync(new URL('../src/screens/ui/tokens.ts', import.meta.url), `// Written by scripts/build-tokens.mjs from Primer Primitives ${version('primitives')} and Octicons ${version('octicons')} (MIT, see THIRD-PARTY.md). Do not edit by hand.
export const TOKENS = \`:root{${Object.entries(tokens).map(([k, v]) => `--${k}:${v}`).join(';')}}\`;
export const ICONS = ${JSON.stringify(icons, null, 2)} as const;
`);
