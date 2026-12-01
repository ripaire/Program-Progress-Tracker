# PPT v2 UI Redesign, Dynamic i18n & 256 MB R2 Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign PPT with a floating `+` multi-action FAB, separated class switcher, zero-button Home navigation, Admin-only App Name + Shared/BYO 256 MB Cloudflare R2 storage toggle, dynamic FR/EN/AR (`RTL`) localization with zero hardcoded UI text, multi-file + social video link attachments, compact Séance advancement below Files, and an in-app no-download viewer.

**Architecture:** Single-file Vue 3 + Tailwind CSS + Firebase Modular v11.6.1 SPA (`Suivi Pédagogique - Gestion de Classe.html`) backed by Firestore (`app_settings/global`, `access_requests`, `banned_emails`, `users/{uid}/...`) and `ppt-admin-proxy` Cloudflare Worker (`ppt-admin-proxy/worker.js`) with an AES-256-GCM encrypted Workers KV vault (`PPT_USER_SECRETS`) and AWS SigV4 presigned R2 URLs for direct browser uploads/views up to 256 MB.

**Tech Stack:** Vue 3 (CDN), Tailwind CSS (CDN), Firebase Modular SDK v11.6.1, Cloud Firestore (`eur3`), Cloudflare Workers + Workers KV + Cloudflare R2 (`ppt` bucket), WebCrypto (AES-256-GCM & HMAC-SHA256 SigV4), Mammoth.js, SheetJS, JSZip, Node.js (`node:test`, `vm.Script`).

**Spec:** [2026-12-01-ppt-v2-r2-i18n-redesign.md](file:///home/ubuntu/disk/wsl/Program%20Progress%20Tracker/docs/superpowers/specs/2026-12-01-ppt-v2-r2-i18n-redesign.md)

## Global Constraints

- Canonical HTML: `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`; source repo: `ripaire/Program-Progress-Tracker`; live GitHub Pages: `https://ripaire.github.io/ppt/` (`ppt/index.html` in `ripaire/ripaire.github.io`).
- Keep PPT's light, mobile-first visual language (`bg-slate-100`/`bg-slate-50`/`white`, `max-w-md`, `indigo-600` accent, inline SVGs).
- Sole Admin: verified `youyouripaire@gmail.com` (`email_verified === true`); two roles only (`admin` and `teacher`).
- Zero hardcoded UI text in templates, modals, auth gate, status pills, or toast/error strings: every label must go through dynamic `t(...)` across `fr`, `en`, and `ar` (with automatic `dir="rtl"` when `ar` is active).
- Max file upload size: `256 MB` (`268435456` bytes) via direct browser-to-R2 AWS SigV4 presigned URLs (never routing 256 MB payloads through the Worker).
- Teacher BYO R2 credentials must be encrypted with AES-256-GCM inside Worker KV under `r2:${uid}` and never returned raw to any client.
- Deploy Firestore rules with `only: "firestore"` (using `firestore-rules-author`) and verify via `firebase_get_security_rules`.

## Review Focus

- Toggling `sharedStorageEnabled` (`true` ↔ `false`) keeps previously uploaded files (`r2_shared` vs `r2_byo`) viewable and deletable without `404` or `412`.
- Deleting a Trimestre, Projet, Séquence, or Séance purges all descendant `r2Key` objects from the matching R2 bucket alongside Firestore nodes.
- Uploading a batch of multiple files where one file exceeds 256 MB or exceeds the 25-file séance cap rejects only invalid/overflow files cleanly with localized feedback without crashing valid uploads.
- Switching language to Arabic (`ar`) flips `<html dir="rtl" lang="ar">`, positions the floating `+` FAB on the logical end (`bottom-20 end-4`), and keeps all Auth Gate + Settings + Viewer labels translated.
- Opening a private Facebook/Instagram video link in the in-app viewer displays a working `"Open in Facebook/Instagram"` fallback when Meta blocks iframe embedding.

---

### Task 1: Firestore Security Rules (`app_settings/global`) & Deploy

**Files:**
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules`

**Interfaces:**
- Produces:
  - `app_settings/global` (`appName`: string `0..80`, `sharedStorageEnabled`: bool, `updatedByUid`: `== request.auth.uid`, `updatedAt`: `== request.time`; `read: true`, `create, update: isAdmin()`, `delete: false`).

- [ ] **Step 1: Update `firestore.rules` using `firestore-rules-author` subagent**
  - Add `isValidAppSettings(data)` and `match /app_settings/{docId}` (restricting `docId == 'global'`) to `firestore.rules` while preserving all existing `access_requests`, `banned_emails`, and `users/{uid}/...` rules.

- [ ] **Step 2: Deploy and verify live Firestore rules**
  - Run `firebase_deploy` with `only: "firestore"`, confirm `Status: success` via `firebase_deploy_status`, then call `firebase_get_security_rules(type: "firestore")` and confirm `app_settings` rules match `firestore.rules`.

- [ ] **Step 3: Commit**
  ```bash
  git add firestore.rules
  git commit -m "feat: add app_settings/global Firestore security rules"
  ```

---

### Task 2: Cloudflare R2 Provisioning, KV Vault & Worker (`ppt-admin-proxy`)

**Files:**
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/wrangler.toml`
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/worker.js`
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/tests/worker.test.mjs`

**Interfaces:**
- Consumes: `app_settings/global` Firestore document from Task 1; Cloudflare bucket `ppt` on account `509a731ea7c92be3421972ba315a8f99`.
- Produces:
  - Cloudflare Worker KV namespace `PPT_USER_SECRETS`, `VAULT_SECRET`, bucket CORS on `ppt`, scoped Admin R2 token (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`)
  - Authenticated `/r2/config` (`GET`, `POST`, `DELETE`), `/r2/presign-upload`, `/r2/presign-view`, `/r2/delete`
  - Updated `/admin/delete-user` (purges `PPT_USER_SECRETS` `r2:${uid}` + `users/${uid}/` in shared `ppt` bucket)

- [ ] **Step 1: Write failing unit tests in `tests/worker.test.mjs`**
  - Test AES-256-GCM vault roundtrip & strict UID isolation (`r2:u1` inaccessible to `u2`) and `GET /r2/config` masking `accountId` without returning `secretAccessKey`.
  - Test `/r2/presign-upload` rejects unapproved/banned users (`403`), rejects `size > 268435456` (`413`), rejects `size <= 0` (`400`), returns `412 BYO_R2_REQUIRED` when `sharedStorageEnabled === false` and KV empty, and signs valid SigV4 PUT URLs under `users/${uid}/files/...` for both `r2_shared` and `r2_byo`.
  - Test `/r2/presign-view` & `/r2/delete` enforce `r2Key.startsWith('users/' + uid + '/')` (`403` otherwise) and route by `storage: 'r2_shared' | 'r2_byo'`.
  - Test `POST /r2/config` attempts `PutBucketCors` and returns `{ configured: true, corsApplied }` cleanly.
  - Test `POST /admin/delete-user` purges `r2:${uid}` from KV and shared R2 prefix `users/${uid}/`.

- [ ] **Step 2: Run tests to verify RED**
  - Run: `node --test tests/worker.test.mjs`
  - Expected: new `/r2/*` tests FAIL.

- [ ] **Step 3: Implement AES-256-GCM KV vault, AWS SigV4 presigning, `/r2/*` endpoints, and admin R2/KV purge in `ppt-admin-proxy/worker.js` and `wrangler.toml`**
  - Verify caller ID token + Firestore `access_requests/{uid}` / `banned_emails/{emailKey}` approval check + Firestore `app_settings/global.sharedStorageEnabled` lookup.
  - Implement WebCrypto AES-256-GCM encrypt/decrypt, AWS SigV4 URL presigning (`AWS4-HMAC-SHA256`, `region: 'auto'`, `service: 's3'`), S3 `PutBucketCors`, `ListObjectsV2` + `DeleteObjects`, and `DELETE` signing.

- [ ] **Step 4: Run tests to verify GREEN**
  - Run: `node --check ppt-admin-proxy/worker.js && node --test tests/worker.test.mjs`
  - Expected: all Worker tests PASS.

- [ ] **Step 5: Provision Cloudflare resources (`PPT_USER_SECRETS` KV, `ppt` bucket CORS, scoped R2 API token, secrets) and deploy `ppt-admin-proxy`**
  - Use `cloudflare_cloudflare:execute` to create KV namespace `PPT_USER_SECRETS`, apply CORS on `ppt` bucket, create scoped R2 token, bind `PPT_USER_SECRETS` + `VAULT_SECRET` + `R2_*` secrets + `worker.js` with `keep_bindings: ["secret_text", "kv_namespace"]`.
  - Verify `GET https://ppt-admin-proxy.younes-ouffa.workers.dev/health` returns `200` with `r2SharedConfigured: true` and `vaultConfigured: true`.

- [ ] **Step 6: Commit**
  ```bash
  git add ppt-admin-proxy/ tests/worker.test.mjs
  git commit -m "feat: add 256MB R2 presigning, encrypted KV vault, and cleanup to ppt-admin-proxy"
  ```

---

### Task 3: Pure i18n (`fr`/`en`/`ar`), Video Link Parser & Multi-File Logic (`PPTCore`)

**Files:**
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html` (`<script id="ppt-domain-helpers">`)
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/tests/ppt-v2-logic.test.mjs`

**Interfaces:**
- Produces on `PPTCore`:
  - `MAX_FILE_SIZE_BYTES = 256 * 1024 * 1024`, `ALLOWED_FILE_EXTS` (pdf, doc, docx, xls, xlsx, ppt, pptx, mp4, webm, mov, m4v, avi, mkv)
  - `I18N` (`fr`, `en`, `ar`) + `translate(lang, key, params)`
  - `parseVideoLink(url)` → `{ ok, platform, embedUrl, canonicalUrl }` (YouTube, Facebook, Instagram)
  - `validateUploadBatch(files, existingCount)` → `{ accepted, rejected }` (checks ext, size `<= 256 MB`, total `<= 25`)
  - `collectDescendantR2Items(nodes, rootId)` → array of `{ r2Key, storage }`
  - `getEffectiveAppName(appSettings, lang)` → custom `appName` or `translate(lang, 'appTitle')`

- [ ] **Step 1: Write failing unit tests in `tests/ppt-v2-logic.test.mjs`**
  - Verify `I18N` parity across `fr`, `en`, and `ar` (identical key sets, non-empty translations, parameter interpolation `{count}`, `{name}`, `{maxMb}`).
  - Verify `parseVideoLink` for YouTube (`watch?v=`, `youtu.be/`, `shorts/`, `live/`), Facebook (`facebook.com/.../videos/...`, `fb.watch/`), Instagram (`/reel/`, `/p/`, `/tv/`), and rejection of non-video/invalid URLs (`javascript:`, unknown domains).
  - Verify `validateUploadBatch` accepts valid multi-file selections (including `.pptx` and `.mp4` up to 256 MB), rejects unsupported extensions, rejects `> 256 MB`, and caps total attachments per séance at `25`.
  - Verify `collectDescendantR2Items` gathers `r2Key` + `storage` recursively across folders and ignores `link` / `legacy_dataurl` entries.
  - Verify `getEffectiveAppName` returns custom `appName` when set and localized `appTitle` when empty.

- [ ] **Step 2: Run tests to verify RED**
  - Run: `node --test tests/ppt-v2-logic.test.mjs`
  - Expected: FAIL (`I18N`, `parseVideoLink`, etc. not defined yet).

- [ ] **Step 3: Implement `I18N`, `translate`, `parseVideoLink`, `validateUploadBatch`, `collectDescendantR2Items`, and `getEffectiveAppName` in `<script id="ppt-domain-helpers">`**

- [ ] **Step 4: Run tests to verify GREEN**
  - Run: `node --test tests/ppt-auth-logic.test.mjs tests/ppt-v2-logic.test.mjs tests/worker.test.mjs`
  - Expected: all tests PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add "Suivi Pédagogique - Gestion de Classe.html" tests/ppt-v2-logic.test.mjs
  git commit -m "feat: add dynamic FR/EN/AR i18n, video parser, and 256MB file helpers"
  ```

---

### Task 4: UI Redesign, Settings, BYO Cloudflare Modal, In-App Viewer & Live Deployment

**Files:**
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`
- Modify: `/tmp/ripaire-pages/ppt/index.html`

**Interfaces:**
- Consumes: `app_settings/global` (Task 1), `ppt-admin-proxy` `/r2/*` endpoints (Task 2), `PPTCore` i18n/video/file helpers (Task 3).

- [ ] **Step 1: Add CDN viewer libraries (`mammoth`, `xlsx`, `jszip`) & dynamic `<html dir/lang>` binding**
  - Load `mammoth.browser.min.js`, `xlsx.full.min.js`, and `jszip.min.js` in `<head>`.
  - Add reactive watcher updating `document.documentElement.lang`, `document.documentElement.dir`, and `document.title`.

- [ ] **Step 2: Redesign Header, Class Switcher, Home Shortcuts & Floating `+` FAB**
  - Make top-left header brand (`Book icon + effectiveAppName`) clickable to jump Home (`activeTab = 'programme'`, `currentFolderId = null`, `selectedSeanceId = null`).
  - Replace top-bar `+` buttons with the right-header icon cluster: **Cloudflare R2** icon (teachers only when `!sharedStorageEnabled`), **Settings** gear icon, **Admin** shield icon (`isAdmin`), **Profile** avatar icon.
  - Move Class Switcher into a separate sleek bar directly below `<header>` on the `Programme` tab.
  - Clicking `Programme` in the bottom footer resets to Home when already on `Programme`.
  - Add floating `+` FAB (`bottom-20 end-4`) opening the context-aware multi-action menu.

- [ ] **Step 3: Redesign Séance View (`Files` first + compact `Advancement` underneath), Multi-File R2 Upload, Video Links & In-App Viewer**
  - Render **Files** card first with `multiple` file input (progress bars during R2 upload), `+ Video link` modal/action, and **View (`eye`)**, **Download**, **Delete** buttons on every item.
  - Render compact **Advancement** card beneath Files (single-row status pills + compact stopping-point note bar).
  - Implement **In-App Viewer Modal** (`pdf`, `video`, `youtube`/`facebook`/`instagram` embed + fallback button, `docx`, `xls`/`xlsx` sheet tabs, `pptx` slides, legacy `.doc`/`.ppt` download notice).
  - Implement **Settings Modal** (`fr`/`en`/`ar` switcher for everyone; `appName` + `sharedStorageEnabled` toggle for `isAdmin` saving to `app_settings/global`).
  - Implement **Cloudflare BYO R2 Modal** (`Account ID`, `Access Key ID`, `Secret Access Key`, `Bucket Name`, localized setup guide, 1-click Copy CORS JSON, Save/Disconnect via `/r2/config`).
  - Ensure **zero hardcoded UI text** remains across templates and `<script>` (all labels, auth error messages, status labels, dates use `t(...)` / active locale).

- [ ] **Step 4: Run verification suite, syntax check, secret scan & `impeccable detect`**
  - Run: `node --test tests/ppt-auth-logic.test.mjs tests/ppt-v2-logic.test.mjs tests/worker.test.mjs`
  - Run `vm.Script` on all inline `<script>` blocks and scan for leaked secrets.
  - Run `impeccable detect "Suivi Pédagogique - Gestion de Classe.html"` and verify zero new regressions.

- [ ] **Step 5: Commit & Publish**
  - Commit and push to `origin main` in `ripaire/Program-Progress-Tracker`.
  - Copy to `/tmp/ripaire-pages/ppt/index.html`, commit, and push to `origin main` in `ripaire/ripaire.github.io`.
  - Confirm GitHub Pages build reports `status: "built"` and `https://ripaire.github.io/ppt/` returns HTTP 200.
