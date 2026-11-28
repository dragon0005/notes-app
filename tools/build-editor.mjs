// Bundles tools/editor-entry.js into ../vendor/editor.min.js (a single classic script).
import { build } from 'esbuild';

await build({
  entryPoints: [new URL('./editor-entry.js', import.meta.url).pathname],
  outfile: new URL('../vendor/editor.min.js', import.meta.url).pathname,
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020', 'safari15'],
  legalComments: 'eof',
  banner: { js: '/* Tiptap 2.27.3 + tiptap-markdown 0.8.10 (MIT). Built from tools/editor-entry.js */' },
});
console.log('built vendor/editor.min.js');
