/**
 * PPT (Suivi Pédagogique) — Admin & Storage Proxy Worker (Cloudflare Workers)
 *
 * Keeps FIREBASE_WEB_API_KEY, FIREBASE_SA_JSON, VAULT_SECRET, and Admin R2
 * credentials strictly on the server (never exposed in client HTML or GitHub).
 *
 * Endpoints:
 *   GET  /health            — Liveness & secret-configuration flags
 *   GET  /r2/config         — Check whether caller has BYO R2 credentials stored
 *   POST /r2/config         — Encrypt & store caller's BYO R2 credentials in KV + attempt R2 CORS setup
 *   DELETE /r2/config       — Delete caller's stored BYO R2 credentials from KV
 *   GET  /r2/usage          — Measure live R2 object byte usage against the 10 GB quota
 *   POST /r2/presign-upload — Validate approval & 99 MB cap, return direct SigV4 PUT URL
 *   POST /r2/presign-view   — Validate caller prefix ownership, return direct SigV4 GET URL
 *   POST /r2/delete         — Validate caller prefix ownership, delete R2 object(s)
 *   POST /admin/delete-user — Purge teacher KV secret, shared R2 objects, and optional Firebase Auth
 */

const DEFAULT_FIREBASE_PROJECT_ID = 'ppt-ripaire';
const ADMIN_EMAIL = 'youyouripaire@gmail.com';
const MAX_R2_FILE_BYTES = 99 * 1024 * 1024; // 99 MB
const QUOTA_10GB_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const MAX_DELETE_BATCH = 200;

const ALLOWED_R2_CORS_ORIGINS = [
  'https://ripaire.github.io',
  'http://localhost:8080',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
];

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
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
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
  return { ok: true, user: data.users[0], idToken };
}

function firestoreDocUrl(projectId, docPath) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
}

async function verifyApprovedCaller(request, env, projectId) {
  const authCheck = await verifyFirebaseCaller(request, env);
  if (!authCheck.ok) return authCheck;

  const caller = authCheck.user;
  const uid = String(caller?.localId || '').trim();
  if (!uid) {
    return { ok: false, status: 401, detail: 'Invalid caller UID.' };
  }

  if (isAdminUserRecord(caller)) {
    return { ...authCheck, uid, isAdmin: true };
  }

  const emailLower = String(caller?.email || '').trim().toLowerCase();
  const headers = { Authorization: `Bearer ${authCheck.idToken}` };

  if (emailLower) {
    const banResp = await fetch(firestoreDocUrl(projectId, `banned_emails/${encodeURIComponent(emailLower)}`), { headers });
    if (banResp.status === 200) {
      return { ok: false, status: 403, detail: 'Banned account.' };
    }
    if (banResp.status !== 404) {
      return { ok: false, status: 403, detail: 'Unable to verify ban status.' };
    }
  }

  const accessResp = await fetch(firestoreDocUrl(projectId, `access_requests/${encodeURIComponent(uid)}`), { headers });
  if (!accessResp.ok) {
    return { ok: false, status: 403, detail: 'Access request not approved.' };
  }
  const accessDoc = await accessResp.json().catch(() => ({}));
  const status = accessDoc?.fields?.status?.stringValue || '';
  if (status !== 'approved') {
    return { ok: false, status: 403, detail: 'Account approval required.' };
  }

  return { ...authCheck, uid, isAdmin: false };
}

async function fetchSharedStorageEnabled(projectId, idToken) {
  const resp = await fetch(firestoreDocUrl(projectId, 'app_settings/global'), {
    headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
  });
  if (!resp.ok) return false;
  const data = await resp.json().catch(() => ({}));
  return Boolean(data?.fields?.sharedStorageEnabled?.booleanValue);
}

// ---------- Base64 / Hex / Crypto Helpers ----------

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Bytes(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function sha256Hex(data) {
  return bytesToHex(await sha256Bytes(data));
}

async function hmacSha256Bytes(keyData, msg) {
  const rawKey = typeof keyData === 'string' ? new TextEncoder().encode(keyData) : keyData;
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const msgBytes = typeof msg === 'string' ? new TextEncoder().encode(msg) : msg;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, msgBytes));
}

// Compact RFC 1321 MD5 for S3 Content-MD5 (PutBucketCors requires Content-MD5 on S3/R2)
function md5Base64(str) {
  const utf8 = new TextEncoder().encode(str);
  const bitLen = utf8.length * 8;
  const padLen = ((56 - ((utf8.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(utf8.length + 1 + padLen + 8);
  buf.set(utf8);
  buf[utf8.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, bitLen >>> 0, true);
  view.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000), true);

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < buf.length; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(offset + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const temp = D;
      D = C;
      C = B;
      const sum = (A + F + K[i] + M[g]) >>> 0;
      B = (B + ((sum << s[i]) | (sum >>> (32 - s[i])))) >>> 0;
      A = temp;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const digest = new Uint8Array(16);
  const dv = new DataView(digest.buffer);
  dv.setUint32(0, a0, true);
  dv.setUint32(4, b0, true);
  dv.setUint32(8, c0, true);
  dv.setUint32(12, d0, true);
  return bytesToBase64(digest);
}

// ---------- AES-256-GCM KV Vault ----------

async function importVaultKey(vaultSecret) {
  let rawBytes;
  try {
    rawBytes = base64ToBytes(vaultSecret);
  } catch {
    rawBytes = new TextEncoder().encode(String(vaultSecret));
  }
  if (rawBytes.length !== 32) {
    rawBytes = await sha256Bytes(rawBytes);
  }
  return crypto.subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function saveUserR2Vault(env, uid, creds) {
  const key = await importVaultKey(env.VAULT_SECRET);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(creds));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  await env.PPT_USER_SECRETS.put(
    `r2:${uid}`,
    JSON.stringify({ v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(ct)) })
  );
}

async function loadUserR2Vault(env, uid) {
  if (!env.PPT_USER_SECRETS || !env.VAULT_SECRET) return null;
  try {
    const raw = await env.PPT_USER_SECRETS.get(`r2:${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const key = await importVaultKey(env.VAULT_SECRET);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) },
      key,
      base64ToBytes(parsed.ct)
    );
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

function maskAccessKeyId(ak) {
  const s = String(ak || '');
  if (s.length <= 6) return '***';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

// ---------- AWS SigV4 for Cloudflare R2 (S3 Compatible) ----------

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(bucketName, r2Key = '') {
  const base = `/${encodeRfc3986(bucketName)}`;
  if (!r2Key) return base;
  const segments = String(r2Key).split('/').map((seg) => encodeRfc3986(seg));
  return `${base}/${segments.join('/')}`;
}

function formatAmzDates(now = new Date()) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

async function deriveSigningKey(secretAccessKey, dateStamp, region = 'auto', service = 's3') {
  const kDate = await hmacSha256Bytes(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256Bytes(kDate, region);
  const kService = await hmacSha256Bytes(kRegion, service);
  return hmacSha256Bytes(kService, 'aws4_request');
}

async function presignR2Url(creds, { method, r2Key, expiresIn = 900, queryExtras = {} }) {
  const host = `${creds.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = encodeS3Path(creds.bucketName, r2Key);
  const { amzDate, dateStamp } = formatAmzDates();
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;

  const params = {
    ...queryExtras,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${creds.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': 'host',
  };

  const canonicalQuery = Object.keys(params)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(String(params[k]))}`)
    .join('&');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = await deriveSigningKey(creds.secretAccessKey, dateStamp);
  const signature = bytesToHex(await hmacSha256Bytes(signingKey, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function signedR2Fetch(creds, { method, r2Key = '', query = {}, body = '' }) {
  const host = `${creds.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = encodeS3Path(creds.bucketName, r2Key);
  const { amzDate, dateStamp } = formatAmzDates();
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;

  const queryKeys = Object.keys(query).sort();
  const canonicalQuery = queryKeys
    .map((k) => (query[k] === '' ? `${encodeRfc3986(k)}=` : `${encodeRfc3986(k)}=${encodeRfc3986(String(query[k]))}`))
    .join('&');

  const bodyStr = typeof body === 'string' ? body : '';
  const payloadHash = await sha256Hex(bodyStr);

  const signHeaders = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const reqHeaders = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };

  if (bodyStr.length > 0) {
    const md5 = md5Base64(bodyStr);
    signHeaders['content-md5'] = md5;
    reqHeaders['Content-MD5'] = md5;
    reqHeaders['Content-Type'] = 'application/xml';
  }

  const sortedHeaderNames = Object.keys(signHeaders).sort();
  const canonicalHeaders = sortedHeaderNames.map((k) => `${k}:${signHeaders[k]}\n`).join('');
  const signedHeadersList = sortedHeaderNames.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersList,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = await deriveSigningKey(creds.secretAccessKey, dateStamp);
  const signature = bytesToHex(await hmacSha256Bytes(signingKey, stringToSign));

  reqHeaders.Authorization =
    `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeadersList}, Signature=${signature}`;

  const url = canonicalQuery ? `https://${host}${canonicalUri}?${canonicalQuery}` : `https://${host}${canonicalUri}`;
  return fetch(url, {
    method,
    headers: reqHeaders,
    body: bodyStr.length > 0 ? bodyStr : undefined,
  });
}

function buildR2CorsXml() {
  const rules = ALLOWED_R2_CORS_ORIGINS.map(
    (orig) =>
      `  <CORSRule>\n` +
      `    <AllowedOrigin>${orig}</AllowedOrigin>\n` +
      `    <AllowedMethod>GET</AllowedMethod>\n` +
      `    <AllowedMethod>PUT</AllowedMethod>\n` +
      `    <AllowedMethod>HEAD</AllowedMethod>\n` +
      `    <AllowedMethod>DELETE</AllowedMethod>\n` +
      `    <AllowedHeader>*</AllowedHeader>\n` +
      `    <ExposeHeader>ETag</ExposeHeader>\n` +
      `    <MaxAgeSeconds>3600</MaxAgeSeconds>\n` +
      `  </CORSRule>`
  ).join('\n');
  return `<CORSConfiguration>\n${rules}\n</CORSConfiguration>`;
}

function getSharedR2Creds(env) {
  if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_BUCKET_NAME) {
    return null;
  }
  return {
    accountId: String(env.R2_ACCOUNT_ID).trim(),
    accessKeyId: String(env.R2_ACCESS_KEY_ID).trim(),
    secretAccessKey: String(env.R2_SECRET_ACCESS_KEY).trim(),
    bucketName: String(env.R2_BUCKET_NAME).trim(),
  };
}

function sanitizeKeySegment(val, fallback = 'file') {
  const cleaned = String(val || '')
    .replace(/[/\\]+/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return cleaned || fallback;
}

function isOwnedR2Key(r2Key, uid) {
  return typeof r2Key === 'string' && r2Key.startsWith(`users/${uid}/files/`) && !r2Key.includes('..');
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseListBucketKeys(xml) {
  const keys = [];
  const sizes = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let cm;
  let sawContents = false;
  while ((cm = contentsRe.exec(xml)) !== null) {
    sawContents = true;
    const block = cm[1];
    const km = block.match(/<Key>([\s\S]*?)<\/Key>/);
    const sm = block.match(/<Size>(\d+)<\/Size>/);
    if (km) keys.push(decodeXmlEntities(km[1]));
    sizes.push(sm ? Number(sm[1]) : 0);
  }
  if (!sawContents) {
    const keyRe = /<Key>([\s\S]*?)<\/Key>/g;
    let m;
    while ((m = keyRe.exec(xml)) !== null) {
      keys.push(decodeXmlEntities(m[1]));
    }
  }
  const truncatedMatch = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/);
  const nextTokenMatch = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
  return {
    keys,
    sizes,
    isTruncated: truncatedMatch?.[1] === 'true',
    nextContinuationToken: nextTokenMatch ? decodeXmlEntities(nextTokenMatch[1]) : '',
  };
}

async function measureR2Usage(creds, prefix = '') {
  let continuationToken = '';
  let usedBytes = 0;
  let objectCount = 0;

  for (let page = 0; page < 40; page++) {
    const query = { 'list-type': '2' };
    if (prefix) query.prefix = prefix;
    if (continuationToken) query['continuation-token'] = continuationToken;

    const listResp = await signedR2Fetch(creds, { method: 'GET', query });
    if (!listResp.ok) {
      throw new Error(`R2 list failed: HTTP ${listResp.status}`);
    }
    const xml = await listResp.text();
    const parsed = parseListBucketKeys(xml);
    for (let i = 0; i < parsed.keys.length; i++) {
      objectCount++;
      usedBytes += Number(parsed.sizes[i] || 0);
    }

    if (!parsed.isTruncated || !parsed.nextContinuationToken) break;
    continuationToken = parsed.nextContinuationToken;
  }

  return { usedBytes, objectCount, quotaBytes: QUOTA_10GB_BYTES };
}

async function purgeUserSharedR2Objects(creds, uid) {
  const prefix = `users/${uid}/files/`;
  let continuationToken = '';
  let deletedCount = 0;

  for (let page = 0; page < 50; page++) {
    const query = { 'list-type': '2', prefix };
    if (continuationToken) query['continuation-token'] = continuationToken;

    const listResp = await signedR2Fetch(creds, { method: 'GET', query });
    if (!listResp.ok) break;
    const xml = await listResp.text();
    const parsed = parseListBucketKeys(xml);

    for (const key of parsed.keys) {
      if (!key.startsWith(prefix)) continue;
      const delResp = await signedR2Fetch(creds, { method: 'DELETE', r2Key: key });
      if (delResp.ok || delResp.status === 404) deletedCount++;
    }

    if (!parsed.isTruncated || !parsed.nextContinuationToken) break;
    continuationToken = parsed.nextContinuationToken;
  }

  return deletedCount;
}

// ---------- Social Video Metadata & Thumbnail Helper ----------

function extractMetaContent(html, propOrName) {
  const reA = new RegExp(`<meta[^>]+(?:property|name)=["']${propOrName}["'][^>]+content=["']([^"']+)["']`, 'i');
  const reB = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${propOrName}["']`, 'i');
  const raw = reA.exec(html)?.[1] || reB.exec(html)?.[1] || '';
  return raw ? decodeXmlEntities(raw).replace(/\s+/g, ' ').trim() : '';
}

function classifySocialVideoUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, detail: 'Invalid video URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, detail: 'Unsupported URL scheme.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  let provider = '';
  let ytId = '';

  if (host === 'youtu.be') {
    provider = 'youtube';
    ytId = parsed.pathname.split('/').filter(Boolean)[0] || '';
  } else if (host === 'youtube.com' || host === 'm.youtube.com') {
    provider = 'youtube';
    if (parsed.searchParams.get('v')) {
      ytId = parsed.searchParams.get('v');
    } else {
      const segs = parsed.pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live'].includes(segs[0])) ytId = segs[1] || '';
    }
  } else if (host === 'facebook.com' || host === 'm.facebook.com' || host === 'fb.watch') {
    provider = 'facebook';
  } else if (host === 'instagram.com') {
    provider = 'instagram';
  } else {
    return { ok: false, detail: 'Only YouTube, Facebook, and Instagram URLs are allowed.' };
  }

  const canonicalUrl = `https://${parsed.hostname}${parsed.pathname}${parsed.search}`;
  const defaultThumb = provider === 'youtube' && ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : '';
  return { ok: true, provider, canonicalUrl, defaultThumb };
}

async function resolveSocialVideoMetadata(rawUrl) {
  const info = classifySocialVideoUrl(rawUrl);
  if (!info.ok) return info;

  let title = '';
  let thumbnailUrl = info.defaultThumb || '';

  const safeFetch = async (targetUrl, acceptHeader = 'application/json') => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      return await fetch(targetUrl, {
        headers: {
          'Accept': acceptHeader,
          'Accept-Language': 'en-US,fr;q=0.9,ar;q=0.8',
          'User-Agent': 'Mozilla/5.0 (compatible; ProgramProgressTracker/1.0)',
        },
        redirect: 'follow',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  if (info.provider === 'youtube') {
    try {
      const resp = await safeFetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(info.canonicalUrl)}&format=json`);
      if (resp.ok) {
        const data = await resp.json();
        if (data?.title) title = String(data.title).trim();
        if (data?.thumbnail_url && String(data.thumbnail_url).startsWith('https://')) {
          thumbnailUrl = String(data.thumbnail_url).trim();
        }
      }
    } catch {}
  }

  if (!title || !thumbnailUrl) {
    try {
      const resp = await safeFetch(`https://noembed.com/embed?url=${encodeURIComponent(info.canonicalUrl)}`);
      if (resp.ok) {
        const data = await resp.json();
        if (!title && data?.title && !String(data.title).toLowerCase().includes('error')) {
          title = String(data.title).trim();
        }
        if (!thumbnailUrl && data?.thumbnail_url && String(data.thumbnail_url).startsWith('https://')) {
          thumbnailUrl = String(data.thumbnail_url).trim();
        }
      }
    } catch {}
  }

  if (!title || !thumbnailUrl) {
    try {
      const resp = await safeFetch(info.canonicalUrl, 'text/html,application/xhtml+xml');
      if (resp.ok) {
        const html = (await resp.text()).slice(0, 180000);
        if (!title) {
          const ogTitle = extractMetaContent(html, 'og:title') || extractMetaContent(html, 'twitter:title');
          const htmlTitle = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').trim();
          const rawTitle = ogTitle || decodeXmlEntities(htmlTitle).replace(/\s+/g, ' ').trim();
          if (rawTitle && !/^(log in|sign up|instagram|facebook)$/i.test(rawTitle)) {
            title = rawTitle;
          }
        }
        if (!thumbnailUrl) {
          const ogImg = extractMetaContent(html, 'og:image') || extractMetaContent(html, 'twitter:image');
          if (ogImg && ogImg.startsWith('https://')) {
            thumbnailUrl = ogImg;
          }
        }
      }
    } catch {}
  }

  return {
    ok: true,
    provider: info.provider,
    title: title.slice(0, 140),
    thumbnailUrl: thumbnailUrl.slice(0, 1000),
  };
}

// ---------- Google OAuth Service Account Token (Optional Auth Delete) ----------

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

// ---------- Main Fetch Handler ----------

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
          r2SharedConfigured: Boolean(getSharedR2Creds(env)),
          vaultConfigured: Boolean(env.PPT_USER_SECRETS && env.VAULT_SECRET),
        },
        200,
        origin
      );
    }

    // ---- BYO R2 Config Management ----
    if (url.pathname === '/r2/config') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }
      if (!env.PPT_USER_SECRETS || !env.VAULT_SECRET) {
        return jsonResponse({ detail: 'R2 vault not configured on server.' }, 500, origin);
      }

      if (request.method === 'GET') {
        const stored = await loadUserR2Vault(env, authCheck.uid);
        if (!stored) {
          return jsonResponse({ configured: false }, 200, origin);
        }
        return jsonResponse(
          {
            configured: true,
            accountId: stored.accountId,
            bucketName: stored.bucketName,
            accessKeyIdMasked: maskAccessKeyId(stored.accessKeyId),
            updatedAt: stored.updatedAt || null,
          },
          200,
          origin
        );
      }

      if (request.method === 'POST') {
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
        }

        const accountId = String(body?.accountId || '').trim().toLowerCase();
        const accessKeyId = String(body?.accessKeyId || '').trim();
        const secretAccessKey = String(body?.secretAccessKey || '').trim();
        const bucketName = String(body?.bucketName || '').trim().toLowerCase();

        if (!/^[a-f0-9]{32}$/.test(accountId) || !accessKeyId || !secretAccessKey || !/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(bucketName)) {
          return jsonResponse({ detail: 'Invalid R2 credentials or bucket format.' }, 400, origin);
        }

        const creds = {
          accountId,
          accessKeyId,
          secretAccessKey,
          bucketName,
          updatedAt: new Date().toISOString(),
        };

        await saveUserR2Vault(env, authCheck.uid, creds);

        let corsApplied = false;
        try {
          const corsResp = await signedR2Fetch(creds, {
            method: 'PUT',
            query: { cors: '' },
            body: buildR2CorsXml(),
          });
          corsApplied = corsResp.ok;
        } catch {
          corsApplied = false;
        }

        return jsonResponse(
          {
            configured: true,
            corsApplied,
            accountId,
            bucketName,
            accessKeyIdMasked: maskAccessKeyId(accessKeyId),
          },
          200,
          origin
        );
      }

      if (request.method === 'DELETE') {
        await env.PPT_USER_SECRETS.delete(`r2:${authCheck.uid}`);
        return jsonResponse({ configured: false, deleted: true }, 200, origin);
      }
    }

    // ---- Live R2 10 GB Usage Measurement ----
    if (request.method === 'GET' && url.pathname === '/r2/usage') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      const sharedEnabled = await fetchSharedStorageEnabled(projectId, authCheck.idToken);
      const forceByoScope = url.searchParams.get('scope') === 'byo';
      let creds = null;
      let mode = 'byo';
      let prefix = '';

      if (authCheck.isAdmin) {
        creds = (await loadUserR2Vault(env, authCheck.uid)) || getSharedR2Creds(env);
        mode = 'admin_shared';
        prefix = '';
      } else if (!sharedEnabled || forceByoScope) {
        creds = await loadUserR2Vault(env, authCheck.uid);
        mode = 'byo';
        prefix = '';
      } else {
        creds = getSharedR2Creds(env);
        mode = 'shared';
        prefix = `users/${authCheck.uid}/files/`;
      }

      if (!creds) {
        return jsonResponse(
          {
            configured: false,
            mode,
            sharedEnabled,
            usedBytes: 0,
            objectCount: 0,
            quotaBytes: QUOTA_10GB_BYTES,
          },
          200,
          origin
        );
      }

      try {
        const stats = await measureR2Usage(creds, prefix);
        return jsonResponse(
          {
            configured: true,
            mode,
            sharedEnabled,
            ...stats,
          },
          200,
          origin
        );
      } catch (err) {
        return jsonResponse({ detail: err?.message || String(err) }, 502, origin);
      }
    }

    // ---- Presigned Direct R2 Upload (up to 99 MB) ----
    if (request.method === 'POST' && url.pathname === '/r2/presign-upload') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
      }

      const fileId = sanitizeKeySegment(body?.fileId, 'file');
      const fileName = sanitizeKeySegment(body?.fileName, 'attachment');
      const contentType = String(body?.contentType || 'application/octet-stream').trim() || 'application/octet-stream';
      const size = Number(body?.size);

      if (!Number.isFinite(size) || size <= 0) {
        return jsonResponse({ detail: 'Invalid file size.' }, 400, origin);
      }
      if (size > MAX_R2_FILE_BYTES) {
        return jsonResponse({ detail: 'File exceeds 99 MB limit.', maxBytes: MAX_R2_FILE_BYTES }, 413, origin);
      }

      const sharedEnabled = await fetchSharedStorageEnabled(projectId, authCheck.idToken);
      let storage = 'r2_shared';
      let creds = null;

      if (authCheck.isAdmin) {
        const customAdminCreds = await loadUserR2Vault(env, authCheck.uid);
        if (customAdminCreds) {
          creds = customAdminCreds;
          storage = 'r2_byo';
        } else {
          creds = getSharedR2Creds(env);
        }
        if (!creds) {
          return jsonResponse({ detail: 'Admin R2 storage not configured.' }, 500, origin);
        }
      } else if (sharedEnabled) {
        creds = getSharedR2Creds(env);
        if (!creds) {
          return jsonResponse({ detail: 'Shared R2 storage not configured.' }, 500, origin);
        }
      } else {
        creds = await loadUserR2Vault(env, authCheck.uid);
        if (creds) {
          storage = 'r2_byo';
        } else {
          return jsonResponse(
            { code: 'BYO_R2_REQUIRED', detail: 'Personal Cloudflare R2 credentials required.' },
            412,
            origin
          );
        }
      }

      const r2Key = `users/${authCheck.uid}/files/${fileId}_${fileName}`;
      const uploadUrl = await presignR2Url(creds, { method: 'PUT', r2Key, expiresIn: 900 });

      return jsonResponse(
        {
          url: uploadUrl,
          method: 'PUT',
          r2Key,
          storage,
          contentType,
          expiresIn: 900,
        },
        200,
        origin
      );
    }

    // ---- Presigned Direct R2 View / Download ----
    if (request.method === 'POST' && url.pathname === '/r2/presign-view') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
      }

      const r2Key = String(body?.r2Key || '');
      if (!isOwnedR2Key(r2Key, authCheck.uid)) {
        return jsonResponse({ detail: 'Forbidden R2 key prefix.' }, 403, origin);
      }

      const storage = body?.storage === 'r2_byo' ? 'r2_byo' : 'r2_shared';
      const creds = storage === 'r2_byo' ? await loadUserR2Vault(env, authCheck.uid) : getSharedR2Creds(env);
      if (!creds) {
        return jsonResponse(
          storage === 'r2_byo'
            ? { code: 'BYO_R2_REQUIRED', detail: 'Personal R2 credentials missing.' }
            : { detail: 'Shared R2 storage not configured.' },
          storage === 'r2_byo' ? 412 : 500,
          origin
        );
      }

      const queryExtras = {};
      if (body?.fileName) {
        const rawName = String(body.fileName).replace(/["\r\n\\]/g, '_');
        const asciiName = rawName.replace(/[^\x20-\x7e]/g, '_').replace(/;+/g, '_') || 'file';
        const disp = body?.download ? 'attachment' : 'inline';
        queryExtras['response-content-disposition'] = `${disp}; filename="${asciiName}"; filename*=UTF-8''${encodeRfc3986(rawName)}`;
      }
      if (body?.contentType) {
        queryExtras['response-content-type'] = String(body.contentType).trim();
      }

      const viewUrl = await presignR2Url(creds, { method: 'GET', r2Key, expiresIn: 3600, queryExtras });
      return jsonResponse({ url: viewUrl, expiresIn: 3600 }, 200, origin);
    }

    // ---- R2 Object Delete (Single or Batch) ----
    if (request.method === 'POST' && url.pathname === '/r2/delete') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
      }

      const rawItems = Array.isArray(body?.r2Keys)
        ? body.r2Keys
        : body?.r2Key
          ? [{ r2Key: body.r2Key, storage: body.storage }]
          : [];

      if (rawItems.length === 0) {
        return jsonResponse({ ok: true, deletedCount: 0 }, 200, origin);
      }
      if (rawItems.length > MAX_DELETE_BATCH) {
        return jsonResponse({ detail: `Maximum ${MAX_DELETE_BATCH} keys per request.` }, 400, origin);
      }

      for (const item of rawItems) {
        if (!isOwnedR2Key(item?.r2Key, authCheck.uid)) {
          return jsonResponse({ detail: 'Forbidden R2 key prefix.' }, 403, origin);
        }
      }

      const sharedCreds = getSharedR2Creds(env);
      let byoCreds = null;
      let loadedByo = false;
      let deletedCount = 0;

      for (const item of rawItems) {
        const storage = item.storage === 'r2_byo' ? 'r2_byo' : 'r2_shared';
        let creds = sharedCreds;
        if (storage === 'r2_byo') {
          if (!loadedByo) {
            byoCreds = await loadUserR2Vault(env, authCheck.uid);
            loadedByo = true;
          }
          creds = byoCreds;
        }
        if (!creds) continue;

        const delResp = await signedR2Fetch(creds, { method: 'DELETE', r2Key: item.r2Key });
        if (delResp.ok || delResp.status === 404) deletedCount++;
      }

      return jsonResponse({ ok: true, deletedCount }, 200, origin);
    }

    // ---- Smart Video Metadata & Thumbnail Preview Lookup (YouTube / Facebook / Instagram) ----
    if (request.method === 'POST' && url.pathname === '/video/meta') {
      const authCheck = await verifyApprovedCaller(request, env, projectId);
      if (!authCheck.ok) {
        return jsonResponse({ detail: authCheck.detail }, authCheck.status, origin);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ detail: 'Invalid JSON body.' }, 400, origin);
      }

      const rawUrl = String(body?.url || '').trim();
      const meta = await resolveSocialVideoMetadata(rawUrl);
      if (!meta.ok) {
        return jsonResponse({ detail: meta.detail || 'Unsupported video URL.' }, 400, origin);
      }

      return jsonResponse(meta, 200, origin);
    }

    // ---- Admin Delete Teacher (Auth + KV Secret + Shared R2 Purge) ----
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

      let purgedKv = false;
      if (env.PPT_USER_SECRETS) {
        try {
          await env.PPT_USER_SECRETS.delete(`r2:${targetUid}`);
          purgedKv = true;
        } catch {
          purgedKv = false;
        }
      }

      let purgedR2Objects = 0;
      const sharedCreds = getSharedR2Creds(env);
      if (sharedCreds) {
        try {
          purgedR2Objects = await purgeUserSharedR2Objects(sharedCreds, targetUid);
        } catch {
          // Keep going so auth cleanup isn't blocked by R2 network error
        }
      }

      const cleanupMeta = {
        ...(env.PPT_USER_SECRETS ? { purgedKv } : {}),
        ...(sharedCreds ? { purgedR2Objects } : {}),
      };

      if (!env.FIREBASE_SA_JSON) {
        return jsonResponse(
          { ok: true, deletedAuth: false, ...cleanupMeta, reason: 'service_account_not_configured' },
          200,
          origin
        );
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
          return jsonResponse(
            { ok: false, deletedAuth: false, purgedKv, purgedR2Objects, detail: errTxt.slice(0, 300) },
            delResp.status,
            origin
          );
        }
        return jsonResponse({ ok: true, deletedAuth: true, purgedKv, purgedR2Objects }, 200, origin);
      } catch (err) {
        return jsonResponse(
          { ok: false, deletedAuth: false, purgedKv, purgedR2Objects, detail: err?.message || String(err) },
          500,
          origin
        );
      }
    }

    return jsonResponse({ detail: 'Not found' }, 404, origin);
  },
};
