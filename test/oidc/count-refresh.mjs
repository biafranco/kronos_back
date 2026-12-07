import { appendFileSync } from 'node:fs';

// Installed only in the disposable frontend process. Record a marker, never credentials.
const realFetch = globalThis.fetch;
const endpoint = process.env.KRONOS_OIDC_ISSUER + '/protocol/openid-connect/token';
globalThis.fetch = function (input, options) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === endpoint && options?.method === 'POST' &&
      new URLSearchParams(options.body).get('grant_type') === 'refresh_token') {
    appendFileSync(process.env.KRONOS_TEST_REFRESH_LOG, '1\n');
  }
  return realFetch.call(this, input, options);
};
