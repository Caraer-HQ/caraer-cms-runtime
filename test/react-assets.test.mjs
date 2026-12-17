import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import worker from '../cloudflare/module-assets.mjs';

const origin = 'https://preview-staging.caraer-edge.com';
const local = 'http://127.0.0.1:5182';
const publicOrigin = 'https://modules.caraer-edge.com';
const served = Buffer.from('export const module = "example";');
const digest = createHash('sha256').update(served).digest('hex');
const key = `app/1.0.0/preview/${digest}/index.react.js`;
const asset = '/module-assets/' + key;

function fixture(mock) {
  const data = new Map();
  let active = true;
  let approved = false;
  let reads = 0;
  mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    const allowed = url.pathname.endsWith('/react-module-public-access')
      ? approved && body.key === key
      : active && (
        body.origin === "tauri://localhost" ? body.ticket === "ios.signed"
          : body.origin === "http://tauri.localhost" ? body.ticket === "android.signed"
          : body.origin === local ? body.ticket === 'local.signed'
          : [origin, 'https://beta.caraer.com'].includes(body.origin) && body.ticket === 'staging.signed'
      ) && (body.key == null || body.key === key);
    return new Response(null, { status: allowed ? 204 : 403 });
  });
  const env = {
    PILOT_ORIGIN: origin,
    PUBLIC_ORIGIN: publicOrigin,
    API_ORIGIN: 'https://api.example.test',
    BETA_PORTAL_ORIGIN: 'https://beta.caraer.com',
    LOCAL_PORTAL_ORIGIN: local,
    STAGE_SECRET: 'staging-fixture',
    ARTIFACTS: {
      async head(path) { return data.get(path); },
      async get(path) { reads++; return data.get(path); },
      async put(path, body, options) {
        if (data.has(path)) return null;
        const value = { body, customMetadata: options.customMetadata };
        data.set(path, value);
        return value;
      },
    },
  };
  return {
    reads: () => reads,
    revoke: () => { active = false; approved = false; },
    approve: () => { approved = true; },
    request(path, options = {}, host = origin) {
      return worker.fetch(new Request(host + path, options), env);
    },
  };
}

test('retains identical staged uploads and rejects tampering before storage', async ({ mock }) => {
  const app = fixture(mock);
  const path = '/internal/module-assets/' + key;
  const headers = { Authorization: 'Bearer staging-fixture', 'X-Artifact-Sha256': digest };
  assert.equal((await app.request(path, { method: 'PUT', body: served })).status, 403);
  assert.equal((await app.request(path, { method: 'PUT', body: 'tampered', headers })).status, 422);
  assert.equal((await app.request(path, { method: 'PUT', body: served, headers })).status, 201);
  assert.equal((await app.request(path, { method: 'PUT', body: served, headers })).status, 200);
});

test('enforces ticket origin, installed release and revocation before private reads', async ({ mock }) => {
  const app = fixture(mock);
  await app.request('/internal/module-assets/' + key, {
    method: 'PUT', body: served,
    headers: { Authorization: 'Bearer staging-fixture', 'X-Artifact-Sha256': digest },
  });
  assert.equal((await app.request(asset)).status, 403);
  const exchange = { method: 'POST', body: JSON.stringify({ ticket: 'staging.signed' }) };
  assert.equal((await app.request('/module-assets/session', { ...exchange, headers: { Origin: 'https://other.example.test' } })).status, 403);
  const session = await app.request('/module-assets/session', { ...exchange, headers: { Origin: origin } });
  assert.equal(session.status, 204);
  const cookie = session.headers.get('Set-Cookie');
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  const headers = { Cookie: cookie.split(';')[0] };
  assert.equal((await app.request(asset.replace('1.0.0', '2.0.0'), { headers })).status, 403);
  const authorized = await app.request(asset, { headers });
  assert.equal(authorized.status, 200);
  assert.equal(await authorized.text(), served.toString());
  assert.equal(authorized.headers.get('Cache-Control'), 'private, no-store');
  app.revoke();
  assert.equal((await app.request(asset, { headers })).status, 403);
  assert.equal(app.reads(), 1);
});

test('serves a public artifact only after the backend has approved its exact release', async ({ mock }) => {
  const app = fixture(mock);
  await app.request('/internal/module-assets/' + key, {
    method: 'PUT', body: served,
    headers: { Authorization: 'Bearer staging-fixture', 'X-Artifact-Sha256': digest },
  });
  assert.equal((await app.request(asset, {}, publicOrigin)).status, 404);
  app.approve();
  const published = await app.request(asset, {}, publicOrigin);
  assert.equal(published.status, 200);
  assert.equal(published.headers.get('Access-Control-Allow-Origin'), '*');
  app.revoke();
  assert.equal((await app.request(asset, {}, publicOrigin)).status, 404);
  assert.equal(app.reads(), 1);
});

test('serves the staged portal shell after the private asset routes', async () => {
  const requests = [];
  const env = {
    PILOT_ORIGIN: origin,
    PORTAL_ASSETS: {
      fetch(request) {
        requests.push(new URL(request.url).pathname);
        return new Response('staging portal');
      },
    },
  };
  const page = await worker.fetch(new Request(origin + '/Pilot/object/task'), env);
  assert.equal(await page.text(), 'staging portal');
  assert.equal((await worker.fetch(new Request(origin + asset), env)).status, 403);
  assert.equal((await worker.fetch(new Request(publicOrigin + '/Pilot/object/task'), env)).status, 404);
  assert.deepEqual(requests, ['/Pilot/object/task']);
});

test('binds private CDN requests to one configured portal origin', async ({ mock }) => {
  const app = fixture(mock);
  const beta = 'https://beta.caraer.com';
  const exchange = { method: 'POST', body: JSON.stringify({ ticket: 'staging.signed' }) };
  const path = '/private/beta/module-assets/session';
  assert.equal((await app.request(path, { ...exchange, headers: { Origin: origin } }, publicOrigin)).status, 403);
  const valid = await app.request(path, { ...exchange, headers: { Origin: beta } }, publicOrigin);
  assert.equal(valid.status, 204);
  assert.match(valid.headers.get('Set-Cookie'), /__Secure-caraer-react-assets=.*Path=\/module-assets;.*HttpOnly; Secure; SameSite=Strict/);
  const headers = { Cookie: valid.headers.get('Set-Cookie').split(';')[0] };
  await app.request('/internal/module-assets/' + key, {
    method: 'PUT', body: served,
    headers: { Authorization: 'Bearer staging-fixture', 'X-Artifact-Sha256': digest },
  });
  assert.equal((await app.request('/private/beta' + asset, { headers }, publicOrigin)).status, 200);
  assert.equal((await app.request('/private/local' + asset, { headers }, publicOrigin)).status, 403);
  assert.equal((await app.request(asset, { headers }, publicOrigin)).status, 404);
  assert.equal(app.reads(), 1);
});

test('uses a distinct host-only cookie for the HTTP loopback pilot', async ({ mock }) => {
  const app = fixture(mock);
  const localSession = await app.request('/private/local/module-assets/session', {
    method: 'POST', headers: { Origin: local }, body: JSON.stringify({ ticket: 'local.signed' }),
  }, publicOrigin);
  assert.equal(localSession.status, 204);
  const cookie = localSession.headers.get('Set-Cookie');
  assert.match(cookie, /^caraer-react-assets-local=local\.signed; Path=\/module-assets; Max-Age=300; HttpOnly; SameSite=Strict$/);
  const headers = { Cookie: cookie.split(';')[0] };
  await app.request('/internal/module-assets/' + key, {
    method: 'PUT', body: served,
    headers: { Authorization: 'Bearer staging-fixture', 'X-Artifact-Sha256': digest },
  });
  assert.equal((await app.request('/private/local' + asset, { headers }, publicOrigin)).status, 200);
  assert.equal((await app.request('/private/beta' + asset, { headers }, publicOrigin)).status, 403);
});

test('does not follow a redirect from the access endpoint', async ({ mock }) => {
  const authorize = mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.redirect, 'manual');
    return new Response(null, {
      status: 302,
      headers: { Location: 'https://other.example.test/receive' },
    });
  });
  const result = await worker.fetch(new Request(origin + '/module-assets/session', {
    method: 'POST',
    headers: { Origin: origin },
    body: JSON.stringify({ ticket: 'staging.signed' }),
  }), { PILOT_ORIGIN: origin, API_ORIGIN: 'https://api.example.test' });
  assert.equal(result.status, 403);
  assert.equal(result.headers.get('Set-Cookie'), null);
  assert.equal(authorize.mock.callCount(), 1);
});

test('mobile uses an origin-bound ticket and rechecks the installed release on every read', async ({mock}) => {
  const app = fixture(mock);
  const path = '/private/mobile' + asset;
  await app.request('/internal/module-assets/' + key, {
    method: 'PUT', body: served, headers: {Authorization:'Bearer staging-fixture', 'X-Artifact-Sha256':digest}
  });
  const get = (Origin, token, url = path) => app.request(url, {
    headers:{Origin, Authorization:'Bearer '+token, Cookie:'__Secure-caraer-react-assets=staging.signed'}
  }, publicOrigin);
  const ios = 'tauri://localhost', android = 'http://tauri.localhost';
  assert.equal((await get(ios,'android.signed')).status, 403);
  assert.equal((await get(local,'local.signed')).status, 403);
  assert.equal((await get(android,'')).status, 403);
  assert.equal((await get(ios,'ios.signed', path.replace('/preview/', '/other/'))).status,403);
  assert.equal(app.reads(),0);
  for (const [origin,ticket] of [[ios,'ios.signed'],[android,'android.signed']]){
    const result=await get(origin,ticket);
    assert.equal(result.status,200);
    assert.equal(result.headers.has('Set-Cookie'),false);
    assert.equal(result.headers.get('Cache-Control'),'private, no-store');
    assert.equal(await result.text(), served.toString());
  }
  app.revoke();
  assert.equal((await get(ios,'ios.signed')).status,403);
  assert.equal(app.reads(),2);
});
