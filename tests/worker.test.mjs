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


function createMemoryKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, val) {
      store.set(key, String(val));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeR2TestEnv(overrides = {}) {
  return {
    FIREBASE_WEB_API_KEY: 'key',
    FIREBASE_PROJECT_ID: 'ppt-ripaire',
    VAULT_SECRET: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    R2_ACCOUNT_ID: '509a731ea7c92be3421972ba315a8f99',
    R2_ACCESS_KEY_ID: 'shared_ak',
    R2_SECRET_ACCESS_KEY: 'shared_sk',
    R2_BUCKET_NAME: 'ppt',
    PPT_USER_SECRETS: createMemoryKv(),
    ...overrides,
  };
}

function mockFirebaseAndFirestoreFetch({
  callerUser,
  isBanned = false,
  accessStatus = 'approved',
  sharedStorageEnabled = true,
  r2Handler = null,
}) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.includes('accounts:lookup')) {
      return new Response(JSON.stringify({ users: [callerUser] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/documents/banned_emails/')) {
      return new Response(isBanned ? JSON.stringify({ name: 'ban', fields: {} }) : JSON.stringify({ error: { status: 'NOT_FOUND' } }), {
        status: isBanned ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (u.includes('/documents/access_requests/')) {
      return new Response(
        JSON.stringify({ fields: { status: { stringValue: accessStatus } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('/documents/app_settings/global')) {
      return new Response(
        JSON.stringify({ fields: { sharedStorageEnabled: { booleanValue: sharedStorageEnabled } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('.r2.cloudflarestorage.com')) {
      if (r2Handler) return r2Handler(u, init);
      return new Response('', { status: 200 });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  };
}

test('POST/GET/DELETE /r2/config encrypts BYO credentials in KV scoped strictly per UID and masks secrets', async () => {
  const originalFetch = globalThis.fetch;
  let currentUser = { localId: 'teacher_1', email: 't1@example.com', emailVerified: true };
  let corsStatus = 200;
  globalThis.fetch = async (url, init) => {
    return mockFirebaseAndFirestoreFetch({
      callerUser: currentUser,
      r2Handler: async () => new Response('', { status: corsStatus }),
    })(url, init);
  };

  try {
    const env = makeR2TestEnv();
    const saveReq = new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/config', {
      method: 'POST',
      headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json', Origin: 'https://ripaire.github.io' },
      body: JSON.stringify({
        accountId: '11112222333344445555666677778888',
        accessKeyId: 'byo_access_key',
        secretAccessKey: 'byo_super_secret_key',
        bucketName: 'teacher-bucket',
      }),
    });
    const saveRes = await worker.fetch(saveReq, env);
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.configured, true);
    assert.equal(saveJson.corsApplied, true);

    const rawKv = env.PPT_USER_SECRETS.store.get('r2:teacher_1');
    assert.ok(rawKv && !rawKv.includes('byo_super_secret_key'), 'Secret must be encrypted in KV');

    const getRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/config', {
        method: 'GET',
        headers: { Authorization: 'Bearer t1', Origin: 'https://ripaire.github.io' },
      }),
      env
    );
    const getJson = await getRes.json();
    assert.equal(getJson.configured, true);
    assert.equal(getJson.bucketName, 'teacher-bucket');
    assert.equal(getJson.secretAccessKey, undefined);

    currentUser = { localId: 'teacher_2', email: 't2@example.com', emailVerified: true };
    const otherRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/config', {
        method: 'GET',
        headers: { Authorization: 'Bearer t2', Origin: 'https://ripaire.github.io' },
      }),
      env
    );
    const otherJson = await otherRes.json();
    assert.equal(otherJson.configured, false);

    corsStatus = 403;
    const partialRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/config', {
        method: 'POST',
        headers: { Authorization: 'Bearer t2', 'Content-Type': 'application/json', Origin: 'https://ripaire.github.io' },
        body: JSON.stringify({
          accountId: '99992222333344445555666677778888',
          accessKeyId: 'ak2',
          secretAccessKey: 'sk2',
          bucketName: 'b2',
        }),
      }),
      env
    );
    assert.equal(partialRes.status, 200);
    assert.equal((await partialRes.json()).corsApplied, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /r2/presign-upload enforces approval, 99MB cap, BYO requirement, and SigV4 URL generation', async () => {
  const originalFetch = globalThis.fetch;
  let scenario = {
    callerUser: { localId: 'teacher_1', email: 't1@example.com', emailVerified: true },
    isBanned: false,
    accessStatus: 'approved',
    sharedStorageEnabled: true,
  };
  globalThis.fetch = (url, init) => mockFirebaseAndFirestoreFetch(scenario)(url, init);

  try {
    const env = makeR2TestEnv();

    scenario.accessStatus = 'pending';
    const pendingRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: 'f1', fileName: 'lesson.pdf', contentType: 'application/pdf', size: 1024 }),
      }),
      env
    );
    assert.equal(pendingRes.status, 403);

    scenario.accessStatus = 'approved';
    const tooBigRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: 'f1', fileName: 'huge.mp4', contentType: 'video/mp4', size: 99 * 1024 * 1024 + 1 }),
      }),
      env
    );
    assert.equal(tooBigRes.status, 413);

    const sharedRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: 'f1', fileName: 'cours.mp4', contentType: 'video/mp4', size: 99 * 1024 * 1024 }),
      }),
      env
    );
    assert.equal(sharedRes.status, 200);
    const sharedJson = await sharedRes.json();
    assert.equal(sharedJson.storage, 'r2_shared');
    assert.ok(sharedJson.r2Key.startsWith('users/teacher_1/files/f1_'));
    assert.ok(sharedJson.url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(sharedJson.url.includes('X-Amz-Signature='));

    scenario.sharedStorageEnabled = false;
    const byoMissingRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: 'f2', fileName: 'cours.pdf', contentType: 'application/pdf', size: 2048 }),
      }),
      env
    );
    assert.equal(byoMissingRes.status, 412);
    assert.equal((await byoMissingRes.json()).code, 'BYO_R2_REQUIRED');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /r2/presign-view and /r2/delete enforce user prefix isolation and storage-origin routing', async () => {
  const originalFetch = globalThis.fetch;
  const deletedUrls = [];
  globalThis.fetch = (url, init) =>
    mockFirebaseAndFirestoreFetch({
      callerUser: { localId: 'teacher_1', email: 't1@example.com', emailVerified: true },
      sharedStorageEnabled: false,
      r2Handler: async (u, reqInit) => {
        if (reqInit.method === 'DELETE') deletedUrls.push(u);
        return new Response('', { status: 200 });
      },
    })(url, init);

  try {
    const env = makeR2TestEnv();

    const crossUserView = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-view', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ r2Key: 'users/teacher_2/files/x.pdf', storage: 'r2_shared' }),
      }),
      env
    );
    assert.equal(crossUserView.status, 403);

    const viewRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-view', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ r2Key: 'users/teacher_1/files/f1_doc.pdf', fileName: 'doc.pdf', storage: 'r2_shared', download: false }),
      }),
      env
    );
    assert.equal(viewRes.status, 200);
    const viewJson = await viewRes.json();
    assert.ok(viewJson.url.includes('509a731ea7c92be3421972ba315a8f99.r2.cloudflarestorage.com/ppt/users/teacher_1/files/f1_doc.pdf'));

    const arabicViewRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/presign-view', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ r2Key: 'users/teacher_1/files/f1_doc.pdf', fileName: 'الحصة 1.pdf', storage: 'r2_shared', download: true }),
      }),
      env
    );
    assert.equal(arabicViewRes.status, 200);
    const arabicUrl = new URL((await arabicViewRes.json()).url);
    const disp = arabicUrl.searchParams.get('response-content-disposition') || '';
    assert.ok(!/[^\x20-\x7e]/.test(disp), 'Disposition header must stay strict ASCII');
    assert.ok(disp.includes("filename*=UTF-8''"), 'Disposition must include RFC 6266 UTF-8 filename*');

    const delRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/delete', {
        method: 'POST',
        headers: { Authorization: 'Bearer t1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ r2Keys: [{ r2Key: 'users/teacher_1/files/f1_doc.pdf', storage: 'r2_shared' }] }),
      }),
      env
    );
    assert.equal(delRes.status, 200);
    assert.equal(deletedUrls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /admin/delete-user purges teacher KV secret and shared R2 objects', async () => {
  const originalFetch = globalThis.fetch;
  const r2Calls = [];
  globalThis.fetch = (url, init) =>
    mockFirebaseAndFirestoreFetch({
      callerUser: { localId: 'admin_uid', email: 'youyouripaire@gmail.com', emailVerified: true },
      r2Handler: async (u, reqInit) => {
        r2Calls.push({ method: reqInit.method, url: u });
        if (u.includes('list-type=2')) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Contents><Key>users/teacher_1/files/a.pdf</Key></Contents></ListBucketResult>',
            { status: 200, headers: { 'Content-Type': 'application/xml' } }
          );
        }
        return new Response('', { status: 200 });
      },
    })(url, init);

  try {
    const env = makeR2TestEnv();
    await env.PPT_USER_SECRETS.put('r2:teacher_1', 'encrypted_blob');

    const res = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/admin/delete-user', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'teacher_1' }),
      }),
      env
    );
    assert.equal(res.status, 200);
    assert.equal(env.PPT_USER_SECRETS.store.has('r2:teacher_1'), false);
    assert.ok(r2Calls.some((c) => c.method === 'DELETE' && c.url.includes('users/teacher_1/files/a.pdf')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /r2/usage sums real R2 object bytes against 10 GB quota for Admin and BYO clients', async () => {
  const originalFetch = globalThis.fetch;
  let currentUser = { localId: 'admin_uid', email: 'youyouripaire@gmail.com', emailVerified: true };
  let sharedEnabled = true;

  globalThis.fetch = (url, init) =>
    mockFirebaseAndFirestoreFetch({
      callerUser: currentUser,
      sharedStorageEnabled: sharedEnabled,
      r2Handler: async (u) => {
        if (u.includes('list-type=2') && !u.includes('continuation-token')) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok2</NextContinuationToken><Contents><Key>users/admin_uid/files/a.pdf</Key><Size>104857600</Size></Contents><Contents><Key>users/t1/files/b.mp4</Key><Size>52428800</Size></Contents></ListBucketResult>',
            { status: 200, headers: { 'Content-Type': 'application/xml' } }
          );
        }
        if (u.includes('continuation-token=tok2')) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>users/admin_uid/files/c.docx</Key><Size>2097152</Size></Contents></ListBucketResult>',
            { status: 200, headers: { 'Content-Type': 'application/xml' } }
          );
        }
        return new Response('', { status: 200 });
      },
    })(url, init);

  try {
    const env = makeR2TestEnv();
    const adminRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/usage', {
        method: 'GET',
        headers: { Authorization: 'Bearer admin_tok' },
      }),
      env
    );
    assert.equal(adminRes.status, 200);
    const adminUsage = await adminRes.json();
    assert.equal(adminUsage.configured, true);
    assert.equal(adminUsage.usedBytes, 104857600 + 52428800 + 2097152);
    assert.equal(adminUsage.objectCount, 3);
    assert.equal(adminUsage.quotaBytes, 10 * 1024 * 1024 * 1024);

    currentUser = { localId: 'teacher_1', email: 't1@example.com', emailVerified: true };
    sharedEnabled = false;
    const missingByoUsage = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/usage', {
        method: 'GET',
        headers: { Authorization: 'Bearer t1_tok' },
      }),
      env
    );
    assert.equal(missingByoUsage.status, 200);
    const missingJson = await missingByoUsage.json();
    assert.equal(missingJson.configured, false);
    assert.equal(missingJson.usedBytes, 0);

    sharedEnabled = true;
    const forcedByoUsage = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/r2/usage?scope=byo', {
        method: 'GET',
        headers: { Authorization: 'Bearer t1_tok' },
      }),
      env
    );
    assert.equal(forcedByoUsage.status, 200);
    const forcedByoJson = await forcedByoUsage.json();
    assert.equal(forcedByoJson.configured, false);
    assert.equal(forcedByoJson.mode, 'byo');
    assert.equal(forcedByoJson.usedBytes, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /video/meta fetches title and thumbnail preview safely for YouTube/FB/IG', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const u = String(url);
    if (u.includes('youtube.com/oembed')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            title: 'Algorithmie - Cours Complet',
            thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    }
    if (u.includes('instagram.com/reel/abc123')) {
      return Promise.resolve(
        new Response(
          '<html><head><meta property="og:title" content="Cours Physique Instagram" /><meta property="og:image" content="https://cdn.example.com/ig-thumb.jpg" /></head></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        )
      );
    }
    return mockFirebaseAndFirestoreFetch({
      callerUser: { localId: 'admin_uid', email: 'youyouripaire@gmail.com', emailVerified: true },
    })(url, init);
  };

  try {
    const env = makeR2TestEnv();
    const ytRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/video/meta', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
      }),
      env
    );
    assert.equal(ytRes.status, 200);
    const ytJson = await ytRes.json();
    assert.equal(ytJson.provider, 'youtube');
    assert.equal(ytJson.title, 'Algorithmie - Cours Complet');
    assert.equal(ytJson.thumbnailUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');

    const igRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/video/meta', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.instagram.com/reel/abc123/' }),
      }),
      env
    );
    assert.equal(igRes.status, 200);
    const igJson = await igRes.json();
    assert.equal(igJson.provider, 'instagram');
    assert.equal(igJson.title, 'Cours Physique Instagram');
    assert.equal(igJson.thumbnailUrl, 'https://cdn.example.com/ig-thumb.jpg');

    const badRes = await worker.fetch(
      new Request('https://ppt-admin-proxy.younes-ouffa.workers.dev/video/meta', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin_tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://evil.example.com/payload' }),
      }),
      env
    );
    assert.equal(badRes.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
