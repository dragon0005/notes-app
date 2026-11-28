// Runs every test file in turn. Pass a URL (e.g. the live site) to run the browser tests against it.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = ['sync.test.mjs', 'editor.test.mjs', 'folders.test.mjs', 'guide.test.mjs', 'device.test.mjs'];
const failed = [];
for (const f of files) {
  console.log(`\n=== ${f}`);
  const args = f === 'sync.test.mjs' ? [] : process.argv.slice(2);
  const r = spawnSync(process.execPath, [path.join(dir, f), ...args], { stdio: 'inherit' });
  if (r.status !== 0) failed.push(f);
}
console.log(failed.length ? `\nFAILED: ${failed.join(', ')}` : '\nAll test files passed.');
process.exit(failed.length ? 1 : 0);
