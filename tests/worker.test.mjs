import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ppt-admin-proxy/worker.js';

test('OPTIONS preflight allows ripaire.github.io and rejects unknown origin reflection', async () => {
  const allowedReq = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
    method: 'OPTIONS',
    headers: { Origin: 'https://ripaire.github.io' },
  });
  const allowedRes = await worker.fetch(allowedReq, {});
  assert.equal(allowedRes.status, 204);
  assert.equal(allowedRes.headers.get('Access-Control-Allow-Origin'), 'https://ripaire.github.io');

  const evilReq = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example.com' },
  });
  const evilRes = await worker.fetch(evilReq, {});
  assert.notEqual(evilRes.headers.get('Access-Control-Allow-Origin'), 'https://evil.example.com');
});

test('GET /health reports projectId and configured secret flags without leaking values', async () => {
  const req = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/health', {
    method: 'GET',
    headers: { Origin: 'http://localhost:8080' },
  });
  const res = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'pub-key' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.projectId, 'ppt-ripaire');
  assert.deepEqual(body.keysConfigured, {
    firebaseWebApiKey: true,
    serviceAccount: false,
  });
});

test('POST /admin/delete-user rejects missing Bearer token with 401', async () => {
  const req = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://ripaire.github.io' },
    body: JSON.stringify({ uid: 'teacher_123' }),
  });
  const res = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'key' });
  assert.equal(res.status, 401);
});

test('POST /admin/delete-user rejects non-admin or unverified admin email caller with 403', async () => {
  const originalFetch = globalThis.fetch;
  let lookupUser = { localId: 'teacher_999', email: 't@example.com', emailVerified: true };
  globalThis.fetch = async (url) => {
    if (String(url).includes('accounts:lookup')) {
      return new Response(JSON.stringify({ users: [lookupUser] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  try {
    const req = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fake-token',
        'Content-Type': 'application/json',
        Origin: 'https://ripaire.github.io',
      },
      body: JSON.stringify({ uid: 'teacher_123' }),
    });
    const res1 = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'key' });
    assert.equal(res1.status, 403);

    lookupUser = { localId: 'spoof_uid', email: 'youyouripaire@gmail.com', emailVerified: false };
    const res2 = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'key' });
    assert.equal(res2.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /admin/delete-user rejects self-deletion of admin UID with 400', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('accounts:lookup')) {
      return new Response(JSON.stringify({ users: [{ localId: 'admin_ppt_uid', email: 'youyouripaire@gmail.com', emailVerified: true }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  try {
    const req = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fake-token',
        'Content-Type': 'application/json',
        Origin: 'https://ripaire.github.io',
      },
      body: JSON.stringify({ uid: 'admin_ppt_uid' }),
    });
    const res = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'key' });
    assert.equal(res.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /admin/delete-user returns clean non-fatal response when FIREBASE_SA_JSON is absent', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('accounts:lookup')) {
      return new Response(JSON.stringify({ users: [{ localId: 'admin_ppt_uid', email: 'youyouripaire@gmail.com', emailVerified: true }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  try {
    const req = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fake-token',
        'Content-Type': 'application/json',
        Origin: 'https://ripaire.github.io',
      },
      body: JSON.stringify({ uid: 'teacher_123' }),
    });
    const res = await worker.fetch(req, { FIREBASE_WEB_API_KEY: 'key' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, {
      ok: true,
      deletedAuth: false,
      reason: 'service_account_not_configured',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
