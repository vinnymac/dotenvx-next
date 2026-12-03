#!/usr/bin/env node
// E2E: install a given Next.js version in a throwaway app, build it with the
// packed plugin, start it, and assert an env var from .env reaches runtime.
//
//   node e2e/run.mjs --next 16 --bundler turbopack
//   node e2e/run.mjs --next 15 --bundler webpack
//
// Requires `pnpm build` first (the package is packed from ./dist).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    next: { type: 'string', default: 'latest' },
    bundler: { type: 'string', default: 'turbopack' },
    port: { type: 'string', default: '4599' },
  },
});
const { next: nextSpec, bundler, port } = values;
if (bundler !== 'turbopack' && bundler !== 'webpack') {
  throw new Error(`--bundler must be "turbopack" or "webpack", got "${bundler}"`);
}

const root = resolve(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'dotenvx-next-e2e-'));
const packDir = join(work, 'pack');
const app = join(work, 'app');
mkdirSync(packDir);
mkdirSync(join(app, 'app'), { recursive: true });

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: process.env });

let server;
try {
  run('npm', ['pack', '--pack-destination', packDir], root);
  const tarball = join(packDir, readdirSync(packDir).find((f) => f.endsWith('.tgz')));

  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name: 'e2e-app', private: true, type: 'module' }),
  );
  writeFileSync(
    join(app, 'next.config.mjs'),
    "import { withDotenvx } from '@fantasticfour/dotenvx-next';\nexport default withDotenvx({});\n",
  );
  writeFileSync(
    join(app, 'app/layout.js'),
    'export default function L({ children }) { return <html><body>{children}</body></html>; }\n',
  );
  writeFileSync(
    join(app, 'app/page.js'),
    "export const dynamic = 'force-dynamic';\nexport default function P() { return <p id=\"v\">{process.env.HELLO_E2E}</p>; }\n",
  );
  writeFileSync(join(app, '.env'), 'HELLO_E2E=world\n');

  run(
    'npm',
    ['i', `next@${nextSpec}`, 'react@19', 'react-dom@19', '@dotenvx/dotenvx@1', tarball, '--no-audit', '--no-fund'],
    app,
  );
  const installed = JSON.parse(
    execFileSync('npm', ['ls', 'next', '--json'], { cwd: app }).toString(),
  ).dependencies.next.version;
  console.log(`\n==> Next.js ${installed}, bundler ${bundler}\n`);

  run('npx', ['next', 'build', ...(bundler === 'webpack' ? (installed.startsWith('15.') ? [] : ['--webpack']) : ['--turbopack'])], app);

  server = spawn('npx', ['next', 'start', '-p', port], { cwd: app, stdio: 'inherit' });
  let html;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      html = await (await fetch(`http://localhost:${port}`)).text();
      break;
    } catch {}
  }
  if (!html) throw new Error('server did not respond');
  if (!html.includes('<p id="v">world</p>')) {
    throw new Error(`HELLO_E2E not injected at runtime. Got:\n${html}`);
  }
  console.log(`PASS: Next.js ${installed} (${bundler})`);
} finally {
  server?.kill();
  rmSync(work, { recursive: true, force: true });
}
