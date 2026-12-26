import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const entries = await readdir(new URL('../tests', import.meta.url), { withFileTypes: true });
const files = entries
  .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mts'))
  .map((entry) => join('tests', entry.name));

if (files.length === 0) {
  console.error('No smoke tests found.');
  process.exit(1);
}

const reactDomTests = new Set(['inbox-channel-delivery-status.test.mts', 'automation-stage-filters.test.mts'].map(name => join('tests', name)));
const serverTests = files.filter((file) => !reactDomTests.has(file));
const groups = [
  { conditions: ['--conditions=react-server'], tests: serverTests },
  { conditions: [], tests: files.filter((file) => reactDomTests.has(file)) },
];

// The server tests load Next.js server-only modules. The delivery UI test
// renders through react-dom/server, which requires React's default condition.
for (const { conditions, tests } of groups) {
  if (!tests.length) continue;
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', ...conditions, '--import', 'tsx', '--test',
      '--test-concurrency=4', ...tests], {
      stdio: 'inherit',
      shell: false,
    });
    child.on('error', (error) => {
      console.error(error.message);
      resolve(1);
    });
    child.on('exit', (status) => resolve(status ?? 1));
  });
  if (code !== 0) process.exitCode = code;
}
