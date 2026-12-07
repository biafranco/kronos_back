import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const suffix = randomBytes(12).toString('hex');
const container = `kronos-integration-${suffix}`;
const database = `kronos_test_${suffix}`;
const password = randomBytes(24).toString('hex');
const dockerEnv = { ...process.env, POSTGRES_PASSWORD: password };
let started = false;
let child;
const args = process.argv.slice(2);
let interrupted = false;

function docker(args, quiet = false) {
  const result = spawnSync('docker', args, {
    env: dockerEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'],
    timeout: 120_000,
  });
  if (result.error) throw result.error;
  return result;
}

function sql(statement, expectedFailure) {
  const result = spawnSync('docker', [
    'exec', '-i', container, 'psql', '-X', '--no-password', '-v', 'ON_ERROR_STOP=1',
    '-d', database, '-U', 'kronos_test',
  ], { input: statement, encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw result.error;
  if (expectedFailure ? result.status === 0 || !result.stderr.includes(expectedFailure) : result.status !== 0) {
    throw new Error('Unexpected result applying disposable upgrade fixture SQL');
  }
}

async function prepareUpgrade(env) {
  const root = 'prisma/migrations';
  const focus = '20261206010000_unique_active_focus_session';
  for (const name of readdirSync(root).filter(name => /^\d{14}_/.test(name) && name < focus).sort()) {
    sql(readFileSync(`${root}/${name}/migration.sql`, 'utf8'));
    await run(['exec', 'prisma', 'migrate', 'resolve', '--applied', name], env);
  }
  sql(readFileSync('test/integration/upgrade-seed.sql', 'utf8'));
  sql(readFileSync(`${root}/${focus}/migration.sql`, 'utf8'), 'could not create unique index');
  sql(`DELETE FROM "FocusSession" WHERE id = 'upgrade-duplicate'`);
}

function run(args, env) {
  if (interrupted) throw new Error('Integration run interrupted');
  return new Promise((resolve, reject) => {
    child = spawn('pnpm', args, { env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => {
      child = undefined;
      if (code === 0) resolve();
      else reject(new Error(`Integration command failed: pnpm ${args[0]} ${args[1]}`));
    });
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });
}

try {
  const launch = docker([
    'run', '--detach', '--rm', '--name', container,
    '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_USER=kronos_test',
    '--env', `POSTGRES_DB=${database}`, '--publish', '127.0.0.1::5432',
    'postgres:16-alpine',
  ]);
  if (launch.status !== 0) throw new Error('Could not start the disposable PostgreSQL container');
  started = true;

  let ready = false;
  for (let attempt = 0; attempt < 60 && !interrupted; attempt++) {
    const result = docker([
      'exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'kronos_test', '-d', database,
    ], true);
    if (result.status === 0) {
      ready = true;
      break;
    }
    await delay(500);
  }
  if (!ready) throw new Error('Disposable PostgreSQL did not become ready');
  const binding = docker(['port', container, '5432/tcp']).stdout.trim();
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error('Unexpected PostgreSQL port binding');

  // Never forward a configured DATABASE_URL or accept a target as an argument.
  const url = `postgresql://kronos_test:${password}@${binding}/${database}`;
  const env = {
    ...process.env,
    DATABASE_URL: url,
    AI_ENABLED: 'false',
    WHATSAPP_ENABLED: 'false',
    KRONOS_INTEGRATION_DATABASE_URL: url,
    KRONOS_INTEGRATION_DATABASE_NAME: database,
  };
  await run(['exec', 'prisma', 'validate'], env);
  await run(['exec', 'prisma', 'generate'], env);
  if (args[0] === '--upgrade') await prepareUpgrade(env);
  await run(['exec', 'prisma', 'migrate', 'deploy'], env);
  if (args[0] === '--upgrade') {
    sql(readFileSync('test/integration/upgrade-verify.sql', 'utf8'));
    console.log('Disposable upgrade verified, including duplicate active Focus rejection.');
  } else if (args[0] === '--benchmark') {
    await run(['build'], env);
    await run(['exec', 'node', 'test/integration/benchmark.mjs'], env);
  } else if (args[0] === '--oidc') {
    await run(['build'], env);
    await run(['exec', 'node', 'test/oidc/run.mjs'], env);
  } else if (args[0] === '--social') {
    await run(['build'], env);
    await run(['exec', 'node', 'test/run-social-fixture.mjs'], env);
  } else {
    await run(['exec', 'vitest', 'run', '--config', 'vitest.config.integration.ts', ...args], env);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Integration run failed');
  process.exitCode = 1;
} finally {
  if (started && docker(['stop', '--time', '1', container]).status !== 0) {
    console.error(`Could not stop the disposable container ${container}`);
    process.exitCode = 1;
  }
}
