# PPT v2 — UI Redesign, Dynamic FR/EN/AR i18n, 256 MB Cloudflare R2 Storage & In-App Viewer Design

**Date:** 2026-12-01
**Target URL:** `https://ripaire.github.io/ppt/`
**Source HTML:** `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`
**Worker:** `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/worker.js`
**Firestore Rules:** `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules`
**Sole Admin:** Verified email `youyouripaire@gmail.com`

---

## 1. Intent & Why

Upgrade **Suivi Pédagogique (PPT)** from a French-only, 450 KB-attachment curriculum tracker into a multi-lingual (**French / English / Arabic RTL**), streamlined mobile-first teaching workspace where teachers can store and preview **up to 256 MB** pedagogical files (Word, PDF, Excel, PowerPoint, videos) and social video links (YouTube, Facebook, Instagram) in-app without downloading—backed by Cloudflare R2 with an Admin-controlled **Shared Storage vs. Teacher BYO-Storage** switch.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Streamlined Navigation & Header:**
  - Remove top-bar `+` buttons and replace them with a bottom-right (bottom-left in RTL) **floating `+` FAB** above the bottom nav bar that opens a multi-action menu (`+ Trimestre/Projet/Séquence/Séance`, `+ Classe`, and inside a Séance: `+ Upload files`, `+ Add video link`).
  - Move the **Class Switcher** out of the sticky header into a dedicated, clean bar directly below the header on the `Programme` tab.
  - Clicking the top-left header brand (icon + app title) or clicking the `Programme` bottom tab while inside a folder/séance returns straight Home with zero extra buttons.
- **Settings Modal & Dynamic i18n (`fr` / `en` / `ar`):**
  - Add a **Settings gear icon** in the top header next to Access Management (`isAdmin`) and Profile.
  - **Admin-only App Name customization:** Editable inside Settings (`isAdmin` only), persisted in Firestore `app_settings/global.appName` and reflected across Header, Auth Gate, and `<title>`.
  - **Dynamic `fr` / `en` / `ar` localization:** Zero hardcoded UI strings anywhere (Auth Gate, Header, sync badges, class switcher, FAB, Séance view, Settings, Cloudflare modal, Admin modal, Viewer, errors, toasts, dates). Selecting `ar` switches `<html dir="rtl" lang="ar">`.
- **Two-Mode 256 MB Cloudflare R2 Storage (`ppt-admin-proxy`):**
  - **Admin-only Shared Storage Toggle** (`app_settings/global.sharedStorageEnabled`):
    - **Enabled:** Approved teachers share the Admin's `ppt` R2 bucket (`509a731ea7c92be3421972ba315a8f99`, prefix `users/{uid}/...`). The navbar Cloudflare icon is hidden for teachers.
    - **Disabled:** A small **Cloudflare icon** appears in the navbar for teachers to enter their own Cloudflare R2 credentials (`Account ID`, `Access Key ID`, `Secret Access Key`, `Bucket Name`) for their own 10 GB free R2 storage.
  - Credentials are **AES-256-GCM encrypted** inside Cloudflare Workers KV (`PPT_USER_SECRETS`) under `r2:${uid}`, never readable back by any browser or other user, and usable exclusively by that verified Firebase `uid`.
  - Direct browser-to-R2 **AWS SigV4 Presigned PUT / GET** URLs bypass Cloudflare Workers' 100 MB request cap to support **256 MB** files cleanly with live upload progress.
- **Séance Detail Redesign, Multi-File Upload, Video Links & In-App Viewer:**
  - Place **Files** (`Files` / `Fichiers` / `الملفات`) **above** a compact **Advancement** card (1-row status bar + compact stopping-point note bar).
  - Support **multi-file selection** (`multiple`) for `.pdf`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.ppt`, `.pptx`, and videos (`.mp4`, `.webm`, `.mov`, `.m4v`, `.avi`, `.mkv`) up to **256 MB**, plus adding **YouTube / Facebook / Instagram** video links.
  - Add an in-app **View** (`eye`) button beside Download and Delete:
    - PDFs, uploaded videos, and YouTube/Facebook/Instagram embeds render in a viewer modal without downloading (with external-open fallback if Meta blocks framing on private links).
    - `.docx`, `.xls`/`.xlsx`, and `.pptx` render in-browser via client-side CDN libraries (`mammoth`, `SheetJS`, `JSZip`) without sending private files to external servers. (Legacy binary `.doc`/`.ppt` displays a localized notice with one-click Download.)

### Non-Goals
- Server-side LibreOffice conversion for legacy Office 97–2003 binary `.doc`/`.ppt` files.
- Public anonymous file sharing across teachers (all R2 keys and Firestore nodes remain strictly per-user isolated).
- Multi-admin delegation (remains strictly sole Admin `youyouripaire@gmail.com` + `teacher`).

### Anti-Goals
- Proxying 256 MB file bodies through Cloudflare Worker `fetch` (hits Workers' 100 MB limit).
- Storing R2 credentials in `localStorage` or Firestore `users/{uid}` (must stay AES-GCM encrypted in Worker KV).
- Returning raw R2 `Secret Access Key` back to the client in `GET /r2/config`.
- Leaving any hardcoded French text in templates, modals, status labels, or auth errors.

---

## 3. Constraints

1. **Single-file Vue 3 SPA (`Suivi Pédagogique - Gestion de Classe.html`)** deployed to `ripaire.github.io/ppt/index.html` and tracked in `ripaire/Program-Progress-Tracker`.
2. **File size cap:** `MAX_FILE_SIZE_BYTES = 256 * 1024 * 1024` (268,435,456 bytes) enforced in both UI and Worker `/r2/presign-upload`.
3. **Cloudflare R2 CORS requirement:** Direct browser `PUT` / `GET` via presigned URLs requires R2 bucket CORS allowing `GET, PUT, HEAD, DELETE` from `https://ripaire.github.io`, `http://localhost:*`, and `http://127.0.0.1:*` (with `AllowedHeaders: ["*"]`, `ExposeHeaders: ["ETag"]`).
4. **Security Rules (`firestore.rules`):** Any changes to `firestore.rules` must be authored via `firestore-rules-author`, deployed with `only: "firestore"`, and verified via `firebase_get_security_rules`.

---

## 4. Architecture & Detailed Design

### 4.1 Firestore Schema & Rules (`firestore.rules`)
Add `app_settings/global`:
- Fields (4 required & allowed):
  - `appName`: string (`0..80` — empty string falls back to dynamic localized `t('appTitle')`, so toggling `sharedStorageEnabled` never freezes the title in one language; **builder call**)
  - `sharedStorageEnabled`: bool
  - `updatedByUid`: string (`== request.auth.uid`, `1..128`)
  - `updatedAt`: timestamp (`== request.time`)
- Permissions:
  - `read`: `true` (so Auth Gate also displays custom `appName` before login; contains zero PII/secrets)
  - `create`, `update`: `isAdmin() && isValidAppSettings(request.resource.data)`
  - `delete`: `false`

Node attachments (`users/{uid}/nodes/{nodeId}.files[]`):
- Each file entry is compact metadata (`<= 25` items per séance):
  - `id`, `name`, `ext`, `size`, `kind` (`'file' | 'video_link'`), `storage` (`'r2_shared' | 'r2_byo' | 'link' | 'legacy_dataurl'`), `r2Key` (optional, e.g. `users/{uid}/files/{fileId}_{safeName}`), `mimeType` (optional), `url` (for video links), `platform` (`'youtube' | 'facebook' | 'instagram'`, optional), `dataUrl` (optional legacy `<= 450KB`), `addedAt`.
  - Recording `'r2_shared'` vs `'r2_byo'` per file ensures existing files remain viewable and deletable even after the Admin flips `sharedStorageEnabled` (**builder call**).

### 4.2 Cloudflare Worker (`ppt-admin-proxy`) — R2 Presigning, Lifecycle Cleanup & Encrypted KV Vault
- **New Bindings (auto-provisioned on Cloudflare account `509a731ea7c92be3421972ba315a8f99`; builder call):**
  - KV namespace `PPT_USER_SECRETS` (bound as `env.PPT_USER_SECRETS`)
  - Secret `VAULT_SECRET` (random 32-byte base64 secret for AES-256-GCM encryption with random 12-byte IV per write)
  - Admin Shared R2 Secrets: `R2_ACCOUNT_ID` (`509a731ea7c92be3421972ba315a8f99`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (created via scoped R2 API token), `R2_BUCKET_NAME` (`"ppt"`), with bucket CORS configured via Cloudflare API.
- **Auth & Approval Guard on all `/r2/*` routes:**
  - Verify Firebase Bearer ID token via `identitytoolkit.googleapis.com/v1/accounts:lookup`.
  - If `!isAdminUserRecord(user)`, verify caller is NOT in `banned_emails/{emailKey}` and HAS `access_requests/{uid}.status === 'approved'` via Firestore REST API using caller's Bearer token (returning `403` otherwise).
- **Storage Mode Resolution:**
  - `POST /r2/presign-upload` always reads `app_settings/global.sharedStorageEnabled` from Firestore REST API (defaults to `false` if absent):
    - `true`: uses Admin's `R2_*` secrets and returns `storage: 'r2_shared'`.
    - `false`: decrypts `env.PPT_USER_SECRETS.get('r2:' + uid)` and returns `storage: 'r2_byo'` (or `412` `{ code: 'BYO_R2_REQUIRED' }` if unconfigured).
  - `POST /r2/presign-view` and `POST /r2/delete` accept optional `storage` (`'r2_shared' | 'r2_byo'`, defaulting to current mode when omitted) and route to the matching bucket so previously uploaded files stay accessible across toggle changes (**builder call**).
- **Endpoints:**
  - `GET /health` — adds `r2SharedConfigured` and `vaultConfigured` booleans (no secret values).
  - `GET /r2/config` — returns `{ configured: boolean, accountIdMasked: string, bucketName: string, corsApplied?: boolean }` for `uid`.
  - `POST /r2/config` — validates `{ accountId, accessKeyId, secretAccessKey, bucketName }`, attempts automatic S3 `PutBucketCors` for `https://ripaire.github.io`, `http://localhost:*`, and `http://127.0.0.1:*` (if `403` from an Object-only token, still saves and returns `{ corsApplied: false }` so the UI shows the 1-click Copy CORS snippet; **builder call**), encrypts JSON with AES-256-GCM using `VAULT_SECRET`, and saves to `PPT_USER_SECRETS` at `r2:${uid}`.
  - `DELETE /r2/config` — deletes `r2:${uid}` from `PPT_USER_SECRETS`.
  - `POST /r2/presign-upload` — validates `size > 0 && size <= 268435456`, builds safe key `users/${uid}/files/${fileId}_${safeFileName}`, returns `{ url, r2Key, storage, method: 'PUT', headers: { 'Content-Type': contentType } }` signed via AWS SigV4 (`region: 'auto'`, `service: 's3'`, expiry `900s`).
  - `POST /r2/presign-view` — requires `r2Key.startsWith('users/' + uid + '/')`, returns `{ url }` signed via AWS SigV4 `GET` (with `response-content-disposition=attachment; filename="..."` when `download: true`, or `inline` when viewing).
  - `POST /r2/delete` — accepts `{ r2Key, storage }` (or `{ r2Keys: [{ r2Key, storage }] }` batch for folder/séance deletion), requires every `r2Key.startsWith('users/' + uid + '/')`, and executes signed `DELETE` directly from Worker to R2 (**builder call**).
  - `POST /admin/delete-user` (updated) — in addition to deleting Firebase Auth, also deletes `PPT_USER_SECRETS.delete('r2:' + targetUid)` and purges any `users/${targetUid}/` objects in Admin's shared `ppt` R2 bucket via S3 `ListObjectsV2` + `DeleteObjects` (**builder call**).

### 4.3 Frontend UI Redesign & Dynamic i18n (`Suivi Pédagogique - Gestion de Classe.html`)
1. **Top Header (`<header>`):**
   - Left: clickable button wrapping Book icon + dynamic `effectiveAppName` + live status (`Online/Synced`, `Loading`, `Offline`) — tapping returns Home (`activeTab = 'programme'`, `currentFolderId = null`, `selectedSeanceId = null`).
   - Right:
     - **Cloudflare R2 button** (visible to teachers when `!sharedStorageEnabled`, with green/amber indicator dot; opens BYO Cloudflare R2 modal).
     - **Settings gear button** (always visible; opens Settings modal with Language selector `FR/EN/AR` for all users, plus App Name input & Shared Storage toggle for `isAdmin` only).
     - **Admin shield button** (`isAdmin` only, with pending badge).
     - **Profile avatar button** (opens Account modal).
2. **Dedicated Class Switcher Bar (below `<header>`, `activeTab === 'programme'`):**
   - Clean white/slate strip under header with rounded class pills + `%` progress + subtle border/shadow separation (`+ Create class` chip when empty).
3. **Floating `+` Multi-Action FAB (bottom-right, or bottom-left in RTL):**
   - Positioned above the bottom nav (`bottom-20 end-4` using logical CSS / RTL-aware positioning).
   - Toggles a clean backdrop + floating action cards:
     - In `Programme` folder view: `+ <nextLevelLabel>` & `+ Class`
     - In `Séance` detail view: `+ Upload files`, `+ Video link`, `+ Class`
     - In `Classes` view: `+ Class`
4. **Séance Detail View (Files First, Compact Advancement Underneath):**
   - **Files card:** Renamed via i18n (`Files` / `Fichiers` / `الملفات`), multi-file `<input type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,video/*,.mp4,.webm,.mov,.m4v,.avi,.mkv">`, `+ Link` button for YouTube/Facebook/Instagram URLs, live per-file upload progress (`XMLHttpRequest.upload.onprogress` to presigned R2 URL), and 3 action buttons per item: **View (`eye`)**, **Download**, **Delete** (deleting a séance or parent folder also purges descendant R2 files via batch `POST /r2/delete`).
   - **Compact Advancement card (under Files):** Compact 1-line header + 3-pill status selector (`todo` / `in_progress` / `done`) + compact 1-row stopping-point note input with inline Save button.
5. **In-App Viewer Modal:**
   - Supports `video_link` (YouTube `youtube-nocookie.com/embed/...`, Facebook `plugins/video.php`, Instagram `/embed` + external link fallback), uploaded videos (`<video controls>`), PDF (`<iframe>` + Blob fallback if needed), `.docx` (`mammoth`), `.xls/.xlsx` (`SheetJS` sheet tabs + table), `.pptx` (`JSZip` slide XML extractor), and localized download prompt for legacy `.doc`/`.ppt`.
6. **Dynamic `I18N` Dictionary (`fr` / `en` / `ar`):**
   - `t(key, params)` helper with fallback to `fr`, reactive `currentLang` (`localStorage` `ppt_lang`), `watch(currentLang)` updating `document.documentElement.lang` and `document.documentElement.dir = (lang === 'ar' ? 'rtl' : 'ltr')`.

---

## 5. Left to Builder (Implementation Plan Phase)
- Configure CORS on Admin's `ppt` R2 bucket (`https://ripaire.github.io`, `http://localhost:*`, `http://127.0.0.1:*`) via `cloudflare_cloudflare:execute`.
- Create Workers KV namespace `PPT_USER_SECRETS` and generate/bind `VAULT_SECRET` on `ppt-admin-proxy`.
- Exact AWS SigV4 canonical query string signing implementation (verified with unit tests in `tests/worker.test.mjs`).
- Exact `I18N` keys/translations for `fr`, `en`, and `ar`, plus unit tests verifying key parity across all 3 languages (`Object.keys(I18N.fr)` === `en` === `ar`).
