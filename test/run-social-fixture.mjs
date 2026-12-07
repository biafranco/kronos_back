import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const database = process.env.KRONOS_INTEGRATION_DATABASE_NAME;
if (!/^kronos_test_[a-f0-9]{24}$/.test(database ?? '') ||
    process.env.DATABASE_URL !== process.env.KRONOS_INTEGRATION_DATABASE_URL) {
  throw new Error('Run through the disposable integration runner.');
}
const temporary = await mkdtemp(join(tmpdir(), 'kronos-social-test-'));
const fixture = join(temporary, 'fixture.json');
const frontend = resolve(process.env.KRONOS_TEST_FRONTEND ?? '../kronos_front');
const env = { ...process.env, SOCIAL_TEST_DB_NAME: database, SOCIAL_TEST_DB_HOST: '127.0.0.1' };
const server = spawn(process.execPath, ['test/social-fixture.mjs', fixture], { env, stdio: 'inherit' });
const closed = new Promise(resolveExit => server.on('exit', resolveExit));
let suite;
const stop = () => { suite?.kill('SIGTERM'); server.kill('SIGTERM'); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
try {
  let ready = false;
  for (let attempt = 0; attempt < 80 && server.exitCode === null; attempt++) {
    try { JSON.parse(await readFile(fixture, 'utf8')); ready = true; break; } catch { await delay(250); }
  }
  if (!ready) throw new Error('Social fixture did not become ready.');
  suite = spawn('pnpm', ['test:cov'], {
    cwd: frontend, stdio: 'inherit', env: { ...env, SOCIAL_TEST_FIXTURE: fixture },
  });
  const code = await new Promise((resolveExit, reject) => {
    suite.on('error', reject);
    suite.on('exit', resolveExit);
  });
  if (code !== 0) process.exitCode = 1;
} finally {
  stop();
  if (await closed !== 0) process.exitCode = 1;
  await rm(temporary, { recursive: true, force: true });
}
