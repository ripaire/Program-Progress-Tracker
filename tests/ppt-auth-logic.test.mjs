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

test('ADMIN_UID matches sole admin and TEACHING_SUBJECTS has 19 subjects', () => {
  const core = loadPPTCore();
  assert.equal(core.ADMIN_UID, 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1');
  assert.equal(core.TEACHING_SUBJECTS.length, 19);
  assert.ok(core.TEACHING_SUBJECTS.includes('الرياضيات'));
  assert.ok(core.TEACHING_SUBJECTS.includes('اللغة الفرنسية'));
});

test('resolveGateState grants sole admin immediate authenticated access even without subject', () => {
  const core = loadPPTCore();
  const res = core.resolveGateState({
    uid: 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1',
    accessDoc: null,
    bannedDoc: { reason: 'ignored' },
    cachedAccess: null,
    isOnline: true,
  });
  assert.equal(res.state, 'authenticated');
  assert.equal(res.isAdmin, true);
});

test('resolveGateState enforces banned -> rejected -> subject -> pending -> authenticated for teachers', () => {
  const core = loadPPTCore();

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'approved', role: 'teacher', teachingSubject: 'الرياضيات' },
      bannedDoc: { reason: 'Abus' },
      isOnline: true,
    }).state,
    'banned'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'rejected', role: 'teacher', teachingSubject: 'الرياضيات' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'rejected'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'pending', role: 'teacher', teachingSubject: '' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'subject'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'approved', role: 'teacher', teachingSubject: '' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'subject'
  );

  assert.equal(
    core.resolveGateState({
      uid: 't1',
      accessDoc: { status: 'pending', role: 'teacher', teachingSubject: 'الرياضيات' },
      bannedDoc: null,
      isOnline: true,
    }).state,
    'pending'
  );

  const ok = core.resolveGateState({
    uid: 't1',
    accessDoc: { status: 'approved', role: 'teacher', teachingSubject: 'الرياضيات' },
    bannedDoc: null,
    isOnline: true,
  });
  assert.equal(ok.state, 'authenticated');
  assert.equal(ok.isAdmin, false);
});

test('resolveGateState handles offline cached approved user vs uncached offline user', () => {
  const core = loadPPTCore();

  const cachedOk = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: { status: 'approved', role: 'teacher', teachingSubject: 'الرياضيات' },
    isOnline: false,
  });
  assert.equal(cachedOk.state, 'authenticated');

  const uncachedOffline = core.resolveGateState({
    uid: 't1',
    accessDoc: null,
    bannedDoc: null,
    cachedAccess: null,
    isOnline: false,
  });
  assert.equal(uncachedOffline.state, 'login');
});

test('shouldSeedStarterData waits for both snapshots to finish loading and avoids overwriting', () => {
  const core = loadPPTCore();
  assert.equal(core.shouldSeedStarterData({ classesLoaded: false, nodesLoaded: true, classesCount: 0, nodesCount: 0 }), false);
  assert.equal(core.shouldSeedStarterData({ classesLoaded: true, nodesLoaded: false, classesCount: 0, nodesCount: 0 }), false);
  assert.equal(core.shouldSeedStarterData({ classesLoaded: true, nodesLoaded: true, classesCount: 1, nodesCount: 0 }), false);
  assert.equal(core.shouldSeedStarterData({ classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 2 }), false);
  assert.equal(core.shouldSeedStarterData({ classesLoaded: true, nodesLoaded: true, classesCount: 0, nodesCount: 0 }), true);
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

  const node = core.buildNodeDoc({ id: 'n1', parentId: null, type: 'trimestre', title: 'T1', files: [], createdAt: 100 });
  assert.deepEqual(Object.keys(node).sort(), ['createdAt', 'files', 'id', 'parentId', 'title', 'type']);

  const prog = core.buildProgressDoc({ id: 'c1_n1', classId: 'c1', seanceId: 'n1', status: 'done', note: 'p.12', updatedAt: 200 });
  assert.deepEqual(Object.keys(prog).sort(), ['classId', 'id', 'note', 'seanceId', 'status', 'updatedAt']);
});
