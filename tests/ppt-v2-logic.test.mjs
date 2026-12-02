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
  const sandbox = { globalThis: {}, URL, encodeURIComponent };
  sandbox.window = sandbox;
  vm.runInNewContext(match[1], sandbox);
  assert.ok(sandbox.PPTCore, 'Expected PPTCore to be defined on window/globalThis');
  return sandbox.PPTCore;
}

test('I18N provides full fr/en/ar parity with RTL Arabic support and template interpolation', () => {
  const core = loadPPTCore();
  assert.ok(core.I18N && core.I18N.fr && core.I18N.en && core.I18N.ar, 'I18N must define fr, en, ar');

  const frKeys = Object.keys(core.I18N.fr);
  const enKeys = Object.keys(core.I18N.en);
  const arKeys = Object.keys(core.I18N.ar);

  assert.ok(frKeys.length >= 90, 'Expected comprehensive UI dictionary keys');
  assert.deepEqual(new Set(enKeys), new Set(frKeys), 'en keys must match fr keys');
  assert.deepEqual(new Set(arKeys), new Set(frKeys), 'ar keys must match fr keys');

  for (const k of frKeys) {
    assert.equal(typeof core.I18N.fr[k], 'string');
    assert.ok(core.I18N.fr[k].length > 0, `fr.${k} non-empty`);
    assert.ok(core.I18N.en[k].length > 0, `en.${k} non-empty`);
    assert.ok(core.I18N.ar[k].length > 0, `ar.${k} non-empty`);
  }

  assert.equal(core.translate('fr', 'filesTitle'), 'Fichiers');
  assert.equal(core.translate('en', 'filesTitle'), 'Files');
  assert.equal(core.translate('ar', 'filesTitle'), 'الملفات');
  assert.equal(core.translate('unknown', 'filesTitle'), 'Fichiers');
});

test('getEffectiveAppName uses Admin custom appName when non-empty and localized default otherwise', () => {
  const core = loadPPTCore();
  assert.equal(core.getEffectiveAppName({ appName: '  Mon Lycée PPT  ' }, 'en'), 'Mon Lycée PPT');
  assert.equal(core.getEffectiveAppName({ appName: '   ' }, 'en'), core.translate('en', 'appTitle'));
  assert.equal(core.getEffectiveAppName({ appName: '' }, 'ar'), core.translate('ar', 'appTitle'));
  assert.equal(core.getEffectiveAppName(null, 'fr'), core.translate('fr', 'appTitle'));
});

test('parseVideoLink recognizes YouTube, Facebook, and Instagram video URLs and rejects unsafe/unknown URLs', () => {
  const core = loadPPTCore();

  const yt1 = core.parseVideoLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(yt1.ok, true);
  assert.equal(yt1.provider, 'youtube');
  assert.equal(yt1.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(yt1.thumbnailUrl, 'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg');

  const yt2 = core.parseVideoLink('https://youtu.be/abcDEF123_-');
  assert.equal(yt2.ok, true);
  assert.equal(yt2.provider, 'youtube');
  assert.equal(yt2.embedUrl, 'https://www.youtube-nocookie.com/embed/abcDEF123_-');

  const ytShorts = core.parseVideoLink('https://youtube.com/shorts/xyz98765432');
  assert.equal(ytShorts.ok, true);
  assert.equal(ytShorts.embedUrl, 'https://www.youtube-nocookie.com/embed/xyz98765432');

  const fb = core.parseVideoLink('https://www.facebook.com/watch/?v=1234567890');
  assert.equal(fb.ok, true);
  assert.equal(fb.provider, 'facebook');
  assert.ok(fb.embedUrl.startsWith('https://www.facebook.com/plugins/video.php?href='));

  const ig = core.parseVideoLink('https://www.instagram.com/reel/Cxyz123abc/?igsh=foo');
  assert.equal(ig.ok, true);
  assert.equal(ig.provider, 'instagram');
  assert.equal(ig.embedUrl, 'https://www.instagram.com/reel/Cxyz123abc/embed/');

  assert.equal(core.parseVideoLink('javascript:alert(1)').ok, false);
  assert.equal(core.parseVideoLink('https://vimeo.com/12345').ok, false);
  assert.equal(core.parseVideoLink('').ok, false);
});

test('validateUploadBatch validates extensions, 99MB cap, non-empty size, and 25-file ceiling', () => {
  const core = loadPPTCore();
  const MAX = 99 * 1024 * 1024;

  const okBatch = core.validateUploadBatch(
    [
      { name: 'cours.pdf', size: 1024, type: 'application/pdf' },
      { name: 'exo.docx', size: 2048, type: '' },
      { name: 'notes.xlsx', size: 4096, type: '' },
      { name: 'slides.pptx', size: 8192, type: '' },
      { name: 'video.mp4', size: MAX, type: 'video/mp4' },
    ],
    20
  );
  assert.equal(okBatch.ok, true);
  assert.deepEqual(
    Array.from(okBatch.items.map((i) => i.kind)),
    ['pdf', 'word', 'excel', 'powerpoint', 'video']
  );

  const tooBig = core.validateUploadBatch([{ name: 'huge.mp4', size: MAX + 1, type: 'video/mp4' }], 0);
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.errorKey, 'fileTooLarge99');

  const badType = core.validateUploadBatch([{ name: 'malware.exe', size: 100, type: 'application/octet-stream' }], 0);
  assert.equal(badType.ok, false);
  assert.equal(badType.errorKey, 'unsupportedFileType');

  const tooMany = core.validateUploadBatch(
    [{ name: 'a.pdf', size: 100, type: 'application/pdf' }, { name: 'b.pdf', size: 100, type: 'application/pdf' }],
    24
  );
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.errorKey, 'maxFilesReached');
});

test('collectDescendantR2Items recursively extracts R2 keys and storage origin from node subtree', () => {
  const core = loadPPTCore();
  const nodes = [
    { id: 't1', parentId: null, files: [] },
    { id: 'p1', parentId: 't1', files: [] },
    {
      id: 's1',
      parentId: 'p1',
      files: [
        { id: 'f1', r2Key: 'users/u1/files/f1_a.pdf', storage: 'r2_shared' },
        { id: 'f2', dataUrl: 'data:application/pdf;base64,AA==' },
        { id: 'f3', kind: 'video_link', externalUrl: 'https://youtu.be/abc' },
      ],
    },
    {
      id: 's2',
      parentId: 'p1',
      files: [
        { id: 'f4', r2Key: 'users/u1/files/f4_b.mp4', storage: 'r2_byo' },
        { id: 'f6', r2Key: 'users/u1/files/f6_d.pdf', storage: 'dual', r2Storage: 'r2_byo', driveFileId: 'drv_1' },
      ],
    },
    { id: 'other', parentId: null, files: [{ id: 'f5', r2Key: 'users/u1/files/f5_c.pdf', storage: 'r2_shared' }] },
  ];

  const items = JSON.parse(JSON.stringify(core.collectDescendantR2Items(nodes, 't1')));
  assert.deepEqual(items, [
    { r2Key: 'users/u1/files/f1_a.pdf', storage: 'r2_shared' },
    { r2Key: 'users/u1/files/f4_b.mp4', storage: 'r2_byo' },
    { r2Key: 'users/u1/files/f6_d.pdf', storage: 'r2_byo' },
  ]);
});

test('isSafeDocumentUrl enforces strict protocol allowlist against control-char XSS bypasses', () => {
  const core = loadPPTCore();
  assert.equal(core.isSafeDocumentUrl('https://example.com/doc.pdf'), true);
  assert.equal(core.isSafeDocumentUrl('mailto:teacher@example.com'), true);
  assert.equal(core.isSafeDocumentUrl('#section-1'), true);
  assert.equal(core.isSafeDocumentUrl('data:image/png;base64,iVBORw0KGgo='), true);

  assert.equal(core.isSafeDocumentUrl('javascript:alert(1)'), false);
  assert.equal(core.isSafeDocumentUrl('java\tscript:alert(1)'), false);
  assert.equal(core.isSafeDocumentUrl('  \x00java\nscript:alert(1)'), false);
  assert.equal(core.isSafeDocumentUrl('vbscript:msgbox(1)'), false);
  assert.equal(core.isSafeDocumentUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(core.isSafeDocumentUrl('data:image/svg+xml,<svg onload=alert(1)>'), false);
});

test('free-form folders enforce folder-first creation while remaining compatible with legacy nodes', () => {
  const core = loadPPTCore();
  assert.equal(core.canCreateItemOrFile(null), false);
  assert.equal(core.canCreateItemOrFile(''), false);
  assert.equal(core.canCreateItemOrFile('folder_1'), true);

  assert.equal(core.isFolderNode({ type: 'folder' }), true);
  assert.equal(core.isFolderNode({ type: 'trimestre' }), true);
  assert.equal(core.isFolderNode({ type: 'projet' }), true);
  assert.equal(core.isFolderNode({ type: 'sequence' }), true);
  assert.equal(core.isFolderNode({ type: 'lesson' }), false);
  assert.equal(core.isFolderNode({ type: 'seance' }), false);

  assert.equal(core.isItemNode({ type: 'lesson' }), true);
  assert.equal(core.isItemNode({ type: 'seance' }), true);
  assert.equal(core.isItemNode({ type: 'folder' }), false);

  assert.equal(typeof core.I18N.fr.themeDark, 'string');
  assert.equal(typeof core.I18N.en.cfUsageTitle, 'string');
  assert.equal(typeof core.I18N.ar.emptyRootHint, 'string');
});
