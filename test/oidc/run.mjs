import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (!/^kronos_test_[a-f0-9]{24}$/.test(process.env.KRONOS_INTEGRATION_DATABASE_NAME ?? '') ||
    process.env.DATABASE_URL !== process.env.KRONOS_INTEGRATION_DATABASE_URL) {
  throw new Error('Run through the disposable integration runner.');
}

const frontend = resolve(process.env.KRONOS_TEST_FRONTEND ?? '../kronos_front');
const container = `kronos-oidc-${randomBytes(8).toString('hex')}`;
const temporary = mkdtempSync(join(tmpdir(), 'kronos-oidc-'));
const processes = [];
let started = false;
let stage = 'preparar recursos de teste';

function stop() {
  for (const child of processes) {
    if (child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* Already stopped. */ }
    }
  }
  if (started) spawnSync('docker', ['stop', '--time', '1', container], { stdio: 'ignore', timeout: 15000 });
  rmSync(temporary, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stop(); process.exit(1); });

async function port() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function wait(url, expected, attempts = 90) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' }).catch(() => null);
    if (result?.status === expected) return;
    await delay(1000);
  }
  throw new Error('Temporary service did not become ready.');
}

function start(command, args, cwd, env) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
    const messages = bytes.toString().match(/\[Kronos OIDC\] callback rejected: [a-z-]+/g);
    if (messages) for (const message of messages) console.log(message);
  });
  processes.push(child);
  return child;
}

try {
  const [webPort, apiPort, keycloakPort] = await Promise.all([port(), port(), port()]);
  const web = `http://127.0.0.1:${webPort}`;
  const api = `http://127.0.0.1:${apiPort}/api`;
  const identity = `http://127.0.0.1:${keycloakPort}`;
  const issuer = identity + '/realms/kronos';
  const secret = randomBytes(32).toString('base64url');
  const realm = JSON.parse(readFileSync('keycloak/realm/kronos.template.json', 'utf8'));
  realm.sslRequired = 'none';
  realm.accessTokenLifespan = 45;
  const bff = realm.clients.find(({ clientId }) => clientId === 'kronos-web-bff');
  bff.redirectUris = [web + '/auth/callback'];
  bff.attributes['post.logout.redirect.uris'] = web + '/';
  bff.secret = secret;

  const file = join(temporary, 'kronos-realm.json');
  writeFileSync(file, JSON.stringify(realm), { mode: 0o600 });
  // Keycloak's container user needs read access; the random parent remains 0700.
  chmodSync(file, 0o444);
  stage = 'iniciar Keycloak isolado';
  const launch = spawnSync('docker', [
    'run', '--rm', '-d', '--name', container,
    '-p', `127.0.0.1:${keycloakPort}:8080`,
    '-v', `${file}:/opt/keycloak/data/import/kronos-realm.json:ro`,
    '-v', `${resolve('keycloak/themes/kronos')}:/opt/keycloak/themes/kronos:ro`,
    '-e', 'JAVA_OPTS_APPEND=-Xms128m -Xmx512m',
    'quay.io/keycloak/keycloak:26.2.5', 'start-dev', '--import-realm', `--hostname=${identity}`,
  ], { stdio: 'ignore', timeout: 120000 });
  if (launch.status !== 0) throw new Error('Could not start Keycloak.');
  started = true;
  await wait(issuer + '/.well-known/openid-configuration', 200);

  stage = 'iniciar API e frontend isolados';
  const env = {
    ...process.env,
    PORT: String(apiPort), KEYCLOAK_ISSUER: issuer, KEYCLOAK_CLIENT_ID: 'kronos-api',
    KEYCLOAK_AUTHORIZED_CLIENTS: 'kronos-web-bff', WHATSAPP_ENABLED: 'false', AI_ENABLED: 'false',
    KRONOS_AUTH_LOCAL_HTTP: '1', KRONOS_WEB_ORIGIN: web, KRONOS_API_URL: api,
    KRONOS_OIDC_ISSUER: issuer, KRONOS_OIDC_CLIENT_ID: 'kronos-web-bff',
    KRONOS_OIDC_CLIENT_SECRET: secret, KRONOS_OIDC_API_AUDIENCE: 'kronos-api',
    KRONOS_SESSION_DATABASE_URL: process.env.DATABASE_URL,
    KRONOS_SESSION_KEY: randomBytes(32).toString('base64'),
    KRONOS_SESSION_IDLE_SECONDS: '23', KRONOS_SESSION_ABSOLUTE_SECONDS: '240',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  start('node', ['dist/main.js'], process.cwd(), env);
  const refreshLog = join(temporary, 'refresh-count');
  writeFileSync(refreshLog, '', { mode: 0o600 });
  env.KRONOS_TEST_REFRESH_LOG = refreshLog;
  const observer = pathToFileURL(resolve('test/oidc/count-refresh.mjs')).href;
  start('pnpm', ['dev', '--hostname', '127.0.0.1', '--port', String(webPort)], frontend, {
    ...env,
    NODE_OPTIONS: [env.NODE_OPTIONS, '--import=' + observer].filter(Boolean).join(' '),
  });
  await Promise.all([wait(api, 200), wait(web, 200)]);

  stage = 'percorrer cadastro, sessão e autorização no Chromium';
  const browser = spawn('pnpm', ['exec', 'node', 'test/oidc-browser.mjs'], {
    cwd: frontend, env, stdio: 'inherit', detached: true,
  });
  processes.push(browser);
  const code = await new Promise((resolve) => browser.once('exit', resolve));
  if (code !== 0) throw new Error('Browser verification failed.');
} catch {
  console.error(`Falhou: ${stage}.`);
  process.exitCode = 1;
} finally {
  stop();
}
