// Portable hidden launcher for the native MausBot service.
// Uses the Node runtime that starts this script; no absolute machine paths.
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, openSync, closeSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cliCandidates = [
  join(root, 'tooling', 'mausbot', 'node_modules', 'openmausbot'),
  join(root, 'tooling', 'mausbot', 'node_modules', '.pnpm', 'openmausbot@0.1.161', 'node_modules', 'openmausbot'),
];
const cli = cliCandidates.find(candidate => existsSync(join(candidate, 'cli.js')));
if (!cli) {
  console.error(`MausBot CLI missing: ${cliCandidates.join(', ')}`);
  process.exit(1);
}
const dataDir = process.env.PERSONAL_OS_MAUSBOT_DATA_DIR || join(root, '.m2-01-mausbot-data');
mkdirSync(dataDir, {recursive: true});
mkdirSync(join(root, 'logs'), {recursive: true});
const out = openSync(join(root, 'logs', 'mausbot-hidden.log'), 'a');
const err = openSync(join(root, 'logs', 'mausbot-hidden.err.log'), 'a');
const child = spawn(process.execPath, [
  join(cli, 'cli.js'), 'serve', '--local', '--no-open',
  '--data-dir', dataDir, '--port', '18819',
], {
  cwd: cli,
  detached: true,
  stdio: ['ignore', out, err],
  windowsHide: true,
  env: {...process.env, ELECTRON_RUN_AS_NODE: '', OPENMAUS_OPENAI_COMPAT_IDLE_TIMEOUT_MS: '90000'},
});
child.unref();
closeSync(out);
closeSync(err);
