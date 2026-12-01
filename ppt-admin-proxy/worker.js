/**
 * PPT (Suivi Pédagogique) — Admin Proxy Worker (Cloudflare Workers)
 *
 * Keeps FIREBASE_WEB_API_KEY and FIREBASE_SA_JSON strictly on the server as
 * Cloudflare Worker Secrets (never exposed in client HTML or GitHub).
 *
 * Endpoints:
 *   GET  /health            — Liveness & secret-configuration check
 *   POST /admin/delete-user — Deletes a teacher's Firebase Auth account (Admin UID only)
 */

const DEFAULT_FIREBASE_PROJECT_ID = 'ppt-ripaire';
const ADMIN_EMAIL = 'youyouripaire@gmail.com';

function isAdminUserRecord(user) {
  return (
    String(user?.email || '').trim().toLowerCase() === ADMIN_EMAIL &&
    user?.emailVerified === true
  );
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return (
    origin === 'https://ripaire.github.io' ||
    /^https?:\/\/localhost(:\d+)?$/.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin)
  );
}

function corsHeaders(origin) {
  const allowed = isAllowedOrigin(origin) ? origin : 'https://ripaire.github.io';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) },
  });
}

async function verifyFirebaseCaller(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, detail: 'Missing Authorization Bearer token.' };
  }
  if (!env.FIREBASE_WEB_API_KEY) {
    return { ok: false, status: 500, detail: 'FIREBASE_WEB_API_KEY secret missing.' };
  }

  const idToken = match[1].trim();
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !Array.isArray(data.users) || data.users.length === 0) {
    return { ok: false, status: 401, detail: data?.error?.message || 'Invalid Firebase ID token.' };
  }
  return { ok: true, user: data.users[0] };
}

function base64UrlEncodeJson(obj) {
  return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function mintGoogleAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlEncodeJson({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/identitytoolkit',
    iat: now,
    exp: now + 3600,
  })}`;

  const pem = String(sa.private_key || '').replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, '');
  const binKey = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binKey.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(signingInput));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sigBuf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const jwt = `${signingInput}.${sigB64}`;

  const tokResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`,
  });
  const tokData = await tokResp.json().catch(() => ({}));
  if (!tokResp.ok || !tokData.access_token) {
    throw new Error(tokData.error_description || 'OAuth token error');
  }
  return tokData.access_token;
}

export default {
  async fetch(request, env = {}) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse(
        {
          ok: true,
          projectId,
          keysConfigured: {
            firebaseWebApiKey: Boolean(env.FIREBASE_WEB_API_KEY),
            serviceAccount: Boolean(env.FIREBASE_SA_JSON),
          },
        },
        200,
        origin
      );
    }

    if (request.method === 'POST' && url.pathname === '/admin/delete-user') {
      const authCheck = await verifyFirebaseCaller(request, env);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      const callerUid = authCheck.user?.localId || '';
      if (!isAdminUserRecord(authCheck.user)) {
        return jsonResponse({ detail: 'Réservé à l\'administrateur.' }, 403, origin);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
      }

      const targetUid = String(body?.uid || '').trim();
      if (!targetUid || targetUid === callerUid) {
        return jsonResponse({ detail: 'UID cible invalide.' }, 400, origin);
      }

      if (!env.FIREBASE_SA_JSON) {
        return jsonResponse({ ok: true, deletedAuth: false, reason: 'service_account_not_configured' }, 200, origin);
      }

      try {
        const sa = JSON.parse(env.FIREBASE_SA_JSON);
        const accessToken = await mintGoogleAccessToken(sa);
        const delResp = await fetch(
          `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:delete`,
          {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ localId: targetUid }),
          }
        );
        if (!delResp.ok) {
          const errTxt = await delResp.text();
          return jsonResponse({ ok: false, deletedAuth: false, detail: errTxt.slice(0, 300) }, delResp.status, origin);
        }
        return jsonResponse({ ok: true, deletedAuth: true }, 200, origin);
      } catch (err) {
        return jsonResponse({ ok: false, deletedAuth: false, detail: err?.message || String(err) }, 500, origin);
      }
    }

    return jsonResponse({ detail: 'Not found' }, 404, origin);
  },
};
