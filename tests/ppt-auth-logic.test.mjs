import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const HTML_PATH = path.resolve('Suivi Pédagogique - Gestion de Classe.html');

function loadPPTCore() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const match = html.match(/<script id="ppt-domain-helpers">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected <script id="ppt-domain-helpers"> block in HTML');
  const sandbox = { globalThis: {} };
  sandbox.window = sandbox;
  vm.runInNewContext(match[1], sandbox);
  assert.ok(sandbox.PPTCore, 'Expected PPTCore to be defined on window/globalThis');
  return sandbox.PPTCore;
}

test('normalizeEmail trims and lowercases email addresses', () => {
  const core = loadPPTCore();
  assert.equal(core.normalizeEmail('  Teacher.Name@Example.COM  '), 'teacher.name@example.com');
  assert.equal(core.normalizeEmail(null), '');
});

test('ADMIN_EMAIL matches youyouripaire@gmail.com and TEACHING_SUBJECTS has 19 subjects', () => {
  const core = loadPPTCore();
  assert.equal(core.ADMIN_EMAIL, 'youyouripaire@gmail.com');
  assert.equal(core.isAdminUser({ email: 'YouYouRipaire@gmail.com', emailVerified: true }), true);
  assert.equal(core.isAdminUser({ email: 'youyouripaire@gmail.com', emailVerified: false }), false);
  assert.equal(core.isAdminUser({ email: 'teacher@gmail.com', emailVerified: true }), false);
  assert.equal(core.TEACHING_SUBJECTS.length, 19);
  assert.ok(core.TEACHING_SUBJECTS.includes('الرياضيات'));
  assert.ok(core.TEACHING_SUBJECTS.includes('اللغة الفرنسية'));
});

test('resolveGateState grants verified youyouripaire@gmail.com immediate authenticated admin access even without subject', () => {
  const core = loadPPTCore();
  const res = core.resolveGateState({
    uid: 'any_ppt_uid',
    email: 'youyouripaire@gmail.com',
    emailVerified: true,
    accessDoc: null,
    bannedDoc: { reason: 'ignored' },
    cachedAccess: null,
    isOnline: true,
  });
  assert.equal(res.state, 'authenticated');
  assert.equal(res.isAdmin, true);

  const unverified = core.resolveGateState({
    uid: 'any_ppt_uid',
    email: 'youyouripaire@gmail.com',
    emailVerified: false,
    accessDoc: { status: 'pending', role: 'teacher' },
    bannedDoc: null,
    isOnline: true,
  });
  assert.equal(unverified.state, 'pending');
  assert.equal(unverified.isAdmin, false);
});

test('resolveGateState enforces banned -> rejected -> registration_closed -> pending -> authenticated without subject step', () => {
  const core = loadPPTCore();

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'approved', role: 'teacher' },
      bannedDoc: { reason: 'Abus' },
      isOnline: true,
    }).state,
    'banned'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'rejected', role: 'teacher' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'rejected'
  );

  assert.equal(
    core.resolveGateState({
      uid: 'new_u',
      accessDoc: null,
      bannedDoc: null,
      registrationClosed: true,
      isOnline: true,
    }).state,
    'registration_closed'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'pending', role: 'teacher' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'pending'
  );

  const ok = core.resolveGateState({
    uid: 't1',
    accessDoc: { status: 'approved', role: 'teacher' },
    bannedDoc: null,
    isOnline: true,
  });
  assert.equal(ok.state, 'authenticated');
  assert.equal(ok.isAdmin, false);
});

test('resolveGateState handles offline cached approved user, online reconnect grace, and uncached offline notice', () => {
  const core = loadPPTCore();

  const cachedOk = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: { status: 'approved', role: 'teacher', teachingSubject: 'الرياضيات' },
    isOnline: false,
    serverAccessResolved: false,
  });
  assert.equal(cachedOk.state, 'authenticated');

  const reconnectGrace = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: { status: 'approved', role: 'teacher', teachingSubject: 'الرياضيات' },
    isOnline: true,
    serverAccessResolved: false,
  });
  assert.equal(reconnectGrace.state, 'authenticated');

  const uncachedOffline = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: null,
    isOnline: false,
    serverAccessResolved: false,
  });
  assert.equal(uncachedOffline.state, 'login');
  assert.ok(uncachedOffline.errorMessage && uncachedOffline.errorMessage.includes('Hors ligne'));

  const onlineError = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: null,
    isOnline: true,
    serverAccessResolved: true,
    accessError: 'Permission denied',
  });
  assert.equal(onlineError.state, 'login');
  assert.ok(onlineError.errorMessage && onlineError.errorMessage.includes('Permission denied'));
});

test('shouldSeedStarterData only runs once when online, non-cache snapshots finish with zero items', () => {
  const core = loadPPTCore();
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: true, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: false, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: false, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: false, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: true, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: true }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 1, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 2, isOnline: true, classesFromCache: false, nodesFromCache: false }), false);
  assert.equal(core.shouldSeedStarterData({ initialSeedCheckDone: false, classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0, isOnline: true, classesFromCache: false, nodesFromCache: false }), true);
});

test('executeTeacherPurge revokes access_requests/{uid} BEFORE deleting subcollections', async () => {
  const core = loadPPTCore();
  const ops = [];
  await core.executeTeacherPurge({
    uid: 'teacher_1',
    deleteAccessRequest: async (uid) => ops.push(`delete:access_requests/${uid}`),
    purgeCollection: async (uid, col) => ops.push(`purge:users/${uid}/${col}`),
    deleteAuthAccount: async (uid) => ops.push(`auth:${uid}`),
    clearCache: (uid) => ops.push(`cache:${uid}`),
  });
  assert.equal(ops[0], 'delete:access_requests/teacher_1');
  assert.deepEqual(ops.slice(1, 4), [
    'purge:users/teacher_1/classes',
    'purge:users/teacher_1/nodes',
    'purge:users/teacher_1/progress',
  ]);
  assert.equal(ops[4], 'auth:teacher_1');
  assert.equal(ops[5], 'cache:teacher_1');
});

test('resolveMissingAccessAction checks banned_emails before assuming account deletion', async () => {
  const core = loadPPTCore();
  const banResult = await core.resolveMissingAccessAction({
    uid: 'teacher_1',
    email: 'Teacher@Example.com',
    sawAccessRecord: true,
    latestBan: null,
    fetchBanDoc: async (emailKey) => (emailKey === 'teacher@example.com' ? { reason: 'Spam' } : null),
  });
  assert.deepEqual(JSON.parse(JSON.stringify(banResult)), { action: 'banned', banDoc: { reason: 'Spam' } });

  const delResult = await core.resolveMissingAccessAction({
    uid: 'teacher_1',
    email: 'Teacher@Example.com',
    sawAccessRecord: true,
    latestBan: null,
    fetchBanDoc: async () => null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(delResult)), { action: 'deleted', banDoc: null });
});

test('toast container is mounted outside the authenticated v-else shell so auth gate toasts render', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const authShellIdx = html.indexOf('<!-- Mobile-First App Shell (Authenticated Only) -->');
  const toastIdx = html.indexOf('<!-- Toast Notification');
  const firstScriptIdx = html.indexOf('<script id="ppt-domain-helpers">');
  assert.ok(authShellIdx > 0 && toastIdx > authShellIdx && firstScriptIdx > toastIdx);
  const appEndMatches = [...html.slice(0, toastIdx).matchAll(/<\/div>\s*<!-- End App Shell -->/g)];
  assert.equal(appEndMatches.length, 1, 'Toast Notification must sit outside the authenticated v-else shell');
});

test('sortAccessRequests places pending first, then approved, then rejected, and excludes admin delegation', () => {
  const core = loadPPTCore();
  const sorted = core.sortAccessRequests([
    { uid: 'u3', status: 'rejected', email: 'c@x.com' },
    { uid: 'u1', status: 'approved', email: 'a@x.com' },
    { uid: 'u2', status: 'pending', email: 'b@x.com' },
  ]);
  assert.deepEqual(Array.from(sorted, (r) => r.uid), ['u2', 'u1', 'u3']);
});

test('Firestore payload builders match strict firestore.rules schemas', () => {
  const core = loadPPTCore();
  const cls = core.buildClassDoc({ id: 'c1', name: '1ère AS', filiere: 'Scientifique', createdAt: 100 });
  assert.deepEqual(Object.keys(cls).sort(), ['createdAt', 'filiere', 'id', 'name']);

  const linkedCls = core.buildClassDoc({ id: 'c2', name: '1ère AS 2', filiere: 'Scientifique', curriculumId: 'curr_1', createdAt: 105 });
  assert.equal(linkedCls.curriculumId, 'curr_1');

  const node = core.buildNodeDoc({ id: 'n1', parentId: null, type: 'trimestre', title: 'T1', files: [], createdAt: 100 });
  assert.deepEqual(Object.keys(node).sort(), ['createdAt', 'files', 'id', 'parentId', 'title', 'type']);

  const linkedNode = core.buildNodeDoc({ id: 'n2', parentId: 'n1', type: 'folder', title: 'Module', files: [], curriculumId: 'curr_1', createdAt: 110 });
  assert.equal(linkedNode.curriculumId, 'curr_1');

  const prog = core.buildProgressDoc({ id: 'c1_n1', classId: 'c1', seanceId: 'n1', status: 'done', note: 'p.12', updatedAt: 200 });
  assert.deepEqual(Object.keys(prog).sort(), ['classId', 'id', 'note', 'seanceId', 'status', 'updatedAt']);
});
