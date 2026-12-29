// Bundles the kit into one file, because a Claude Code plugin cannot reach outside its own folder.
import { cpSync, rmSync } from 'node:fs';
import { build } from 'esbuild';
await build({
  entryPoints: ['src/cli.ts'], outfile: 'plugin/gtm.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none', minifyWhitespace: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'warning',
});
rmSync('plugin/template', { recursive: true, force: true });
cpSync('template', 'plugin/template', { recursive: true });
// The agents' charters are read at run time, so they ship beside the bundle as well.
rmSync('plugin/charters', { recursive: true, force: true });
cpSync('charters', 'plugin/charters', { recursive: true });
