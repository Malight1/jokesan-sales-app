// Makes one-file copies of the edge functions for pasting into the
// Supabase dashboard editor, which can't see ../_shared or ./prompt.ts.
// The CLI (npx supabase functions deploy) doesn't need these.
// Run: node scripts/edge-single-file.mjs  → supabase/dashboard-paste/<name>.ts
import fs from 'fs';
import path from 'path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const fnDir = path.join(root, 'supabase/functions');
const outDir = path.join(root, 'supabase/dashboard-paste');
fs.mkdirSync(outDir, { recursive: true });
for (const name of ['passport-issue', 'passport-verify', 'bank-explain']) {
  const file = path.join(fnDir, name, 'index.ts');
  let src = fs.readFileSync(file, 'utf8');
  src = src.replace(/^import\s+\{[^}]*\}\s+from\s+'(\.{1,2}\/[^']+)';\s*$/gm, (_m, rel) => {
    const mod = fs.readFileSync(path.resolve(path.dirname(file), rel), 'utf8')
      .replace(/^export\s+/gm, '');
    return `// ---- inlined from ${rel} ----\n${mod.trim()}\n// ---- end of ${rel} ----`;
  });
  if (/from\s+'\.{1,2}\//.test(src)) throw new Error(`${name}: local import left over`);
  fs.writeFileSync(path.join(outDir, `${name}.ts`), `// One-file copy of supabase/functions/${name}/index.ts for the dashboard editor.\n// Do not edit here: change the source and run node scripts/edge-single-file.mjs\n${src}`);
  console.log('wrote', `supabase/dashboard-paste/${name}.ts`);
}
