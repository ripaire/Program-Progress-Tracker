# PPT (Suivi Pédagogique) Auth, Firebase & GitHub Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provision a dedicated `PPT` Firebase project, strict two-role (`admin` / `teacher`) Firestore security rules, a `ppt-admin-proxy` Cloudflare Worker for Auth deletion, full `attendance`-parity auth & access-control UI in PPT's light Vue 3 design language, push source to `ripaire/Program-Progress-Tracker`, and publish to `https://ripaire.github.io/ppt/`.

**Architecture:** Single-file Vue 3 + Tailwind CSS + Firebase Modular v11.6.1 SPA (`Suivi Pédagogique - Gestion de Classe.html`) storing normalized per-user collections (`users/{uid}/classes`, `nodes`, `progress`) and gating access via `access_requests/{uid}` and `banned_emails/{emailKey}`. A companion Cloudflare Worker (`ppt-admin-proxy`) handles privileged Firebase Auth deletion for the sole hardcoded Admin (`o7Y0i3dIobPnKOUA8jG7YyYsh6r1`).

**Tech Stack:** Vue 3 (CDN), Tailwind CSS (CDN), Firebase Modular SDK v11.6.1, Cloud Firestore (`eur3`), Firebase Auth (Google + Email/Password), Cloudflare Workers (`wrangler` / API), Git / GitHub Pages, Node.js (`vm.Script` + `node:test`).

**Spec:** [2026-12-01-ppt-auth-hosting-design.md](file:///home/ubuntu/disk/wsl/Program%20Progress%20Tracker/docs/superpowers/specs/2026-12-01-ppt-auth-hosting-design.md)

## Global Constraints

- Canonical source HTML: `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`; live GitHub Pages target: `https://ripaire.github.io/ppt/` (`ppt/index.html` in `ripaire/ripaire.github.io` `main`); source repo: `ripaire/Program-Progress-Tracker`.
- Keep PPT's light, mobile-first visual language (`bg-slate-100`/`bg-slate-50`/`white`, `max-w-md`, `indigo-600` accent, `Inter` font, `rounded-2xl`/`rounded-3xl`, inline SVGs — no dark-mode shell or Font Awesome).
- Two roles only (`admin` and `teacher`): sole hardcoded Admin UID `o7Y0i3dIobPnKOUA8jG7YyYsh6r1`; all other users locked to `role: 'teacher'`; zero multi-admin delegation UI or rules.
- Mandatory Auth Gate (`loading` → `login` → `subject` → `pending` / `rejected` / `banned` → `authenticated`): never bypass into unauthenticated `Mode local` on `file://` or Firebase init errors.
- Keep all per-séance curriculum attachments under normalized `users/{uid}/nodes/{nodeId}` (not packed into one JSON document).
- Never commit secrets (`FIREBASE_SA_JSON`, `FIREBASE_WEB_API_KEY`, tokens) into HTML, `wrangler.toml`, `worker.js`, or git.
- Deploy Firestore rules with `only: "firestore"` (never `only: "firestore:rules"`) and verify live rules with `firebase_get_security_rules`.

## Review Focus

- Opening via `file://` displays the `file://` warning banner on the login card and keeps Email/Password usable without bypassing the Auth Gate.
- Real-time session revocation immediately locks/signs out an active teacher when the Admin rejects, deletes, or bans them mid-session.
- Offline startup allows previously approved cached teachers (`ppt_access_cache_${uid}`) while blocking uncached/unauthenticated users on the Auth Gate.
- `seedInitialData()` waits until both initial `classes` and `nodes` snapshots resolve before seeding starter data, avoiding race-condition overwrites.
- Calling `POST /admin/delete-user` when `FIREBASE_SA_JSON` is not yet configured returns `{ ok: true, deletedAuth: false, reason: 'service_account_not_configured' }` cleanly without blocking Firestore purge.

---

### Task 1: Firebase Project (`PPT`), Auth Providers & Local Project Config

**Files:**
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/.firebaserc`
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/firebase.json`
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.indexes.json`
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/.gitignore`

**Interfaces:**
- Produces:
  - Firebase project ID (`PPT_PROJECT_ID`, targeting `ppt-ripaire` or closest available `ppt-ripaire-*`)
  - Web App `PPT` public `FIREBASE_CONFIG` (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`)
  - Firestore `(default)` database in `eur3`

- [ ] **Step 1: Create the `PPT` Firebase project and Web App via Firebase MCP**
  - Call `firebase_create_project` with `project_id: "ppt-ripaire"` (fallback `ppt-suivi-ripaire` if taken) and `display_name: "PPT"`.
  - Call `firebase_create_app` (`platform: "web"`, `display_name: "PPT"`), then `firebase_get_sdk_config` to obtain the public Web SDK config.

- [ ] **Step 2: Provision Firestore `(default)` in `eur3` and configure Auth providers & authorized domains**
  - Write `.firebaserc`, `firebase.json` (with `firestore` in `eur3` and `auth.providers` for `emailPassword: true` and `googleSignIn` with `oAuthBrandDisplayName: "Suivi Pédagogique (PPT)"`, `supportEmail: "business.ripaire@gmail.com"`), and empty `firestore.indexes.json` (`{"indexes":[],"fieldOverrides":[]}`).
  - Ensure Firestore `(default)` exists in `eur3`, enable Google + Email/Password Auth providers, and add `ripaire.github.io`, `localhost`, and `127.0.0.1` to Firebase Auth authorized domains (via `firebase_deploy` / Firebase CLI / Identity Toolkit REST if needed).

- [ ] **Step 3: Initialize git and `.gitignore` in `/home/ubuntu/disk/wsl/Program Progress Tracker`**
  - Add `.gitignore` ignoring `.firebase/`, `node_modules/`, `.wrangler/`, `.env*`, and `*.key.json`.
  - Run `git init -b main` and verify `firebase_get_project` + `firebase_get_sdk_config` return active `PPT` project metadata.

- [ ] **Step 4: Commit**
  ```bash
  git add .gitignore .firebaserc firebase.json firestore.indexes.json docs/
  git commit -m "chore: initialize PPT project config and design docs"
  ```

---

### Task 2: Firestore Security Rules (`firestore.rules`)

**Files:**
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules`

**Interfaces:**
- Consumes: `PPT_PROJECT_ID` from Task 1.
- Produces: Deployed & verified Firestore security rules enforcing:
  - `access_requests/{uid}` (8 required + 1 optional `teachingSubject`, `role in ['teacher', 'admin']`, sole `isAdmin()` UID `o7Y0i3dIobPnKOUA8jG7YyYsh6r1`)
  - `banned_emails/{emailKey}` (6 required fields)
  - `users/{uid}/classes/{classId}`, `users/{uid}/nodes/{nodeId}`, `users/{uid}/progress/{progressId}` (owner+approved or admin read/delete; owner+approved create/update with schema validation)
  - Default deny on `/{document=**}`

- [ ] **Step 1: Author `firestore.rules` using the `firestore-rules-author` subagent**
  - Delegate rule authoring for `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules` to `firestore-rules-author`, specifying exact collections, field allowlists, `isAdmin()` (`uid == 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'`), `isBannedUser()`, `isApprovedUser()`, the 19 Arabic `teachingSubject` strings, one-time owner `teachingSubject` update rule, and `role == 'teacher'` lock on non-admin creates/updates.

- [ ] **Step 2: Validate rules syntax and semantics**
  - Run `firebase_validate_security_rules` against `/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules`.
  - Expected: validation passes with zero syntax/type errors.

- [ ] **Step 3: Deploy rules and verify live deployment**
  - Call `firebase_deploy` with `only: "firestore"` (never `firestore:rules`).
  - Immediately call `firebase_get_security_rules(type: "firestore")` and verify the deployed rules match `firestore.rules`.

- [ ] **Step 4: Commit**
  ```bash
  git add firestore.rules
  git commit -m "feat: add two-role Firestore security rules for PPT"
  ```

---

### Task 3: Cloudflare Worker (`ppt-admin-proxy`) for Auth Account Deletion

**Files:**
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/wrangler.toml`
- Create: `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/worker.js`
- Test: `/home/ubuntu/disk/wsl/Program Progress Tracker/tests/worker.test.mjs`

**Interfaces:**
- Consumes: `PPT_PROJECT_ID` and Web `apiKey` from Task 1; Cloudflare account `509a731ea7c92be3421972ba315a8f99`.
- Produces:
  - Deployed worker URL: `https://ppt-admin-proxy.younes-ouffa.workers.dev` (verified `GET /health`)
  - `POST /admin/delete-user` accepting `{ uid: string }` with `Authorization: Bearer <idToken>`

- [ ] **Step 1: Write failing unit tests for `ppt-admin-proxy/worker.js` in `tests/worker.test.mjs`**
  - Test CORS allowlist (`https://ripaire.github.io`, `http://localhost:8080`, rejecting `https://evil.example`).
  - Test `GET /health` returns `200` with `projectId` and `keysConfigured`.
  - Test `POST /admin/delete-user` rejects missing auth (`401`), non-admin caller UID (`403`), self-deletion of `o7Y0i3dIobPnKOUA8jG7YyYsh6r1` (`400`), and returns `{ ok: true, deletedAuth: false, reason: 'service_account_not_configured' }` when `FIREBASE_SA_JSON` is absent.

- [ ] **Step 2: Run tests to verify they fail**
  - Run: `node --test tests/worker.test.mjs`
  - Expected: FAIL (`worker.js` does not exist yet).

- [ ] **Step 3: Implement `ppt-admin-proxy/wrangler.toml` and `ppt-admin-proxy/worker.js`**
  - Export default `{ fetch(request, env) }` (plus named pure helpers for testing if needed, or test via module import) implementing `isAllowedOrigin`, `verifyFirebaseAdmin`, `GET /health`, and `POST /admin/delete-user` using WebCrypto RS256 JWT minting for Identity Toolkit `accounts:delete`.

- [ ] **Step 4: Run tests and syntax check**
  - Run: `node --check ppt-admin-proxy/worker.js && node --test tests/worker.test.mjs`
  - Expected: all tests PASS.

- [ ] **Step 5: Deploy `ppt-admin-proxy` to Cloudflare Workers and verify**
  - Deploy script to account `509a731ea7c92be3421972ba315a8f99` (preserving any secrets with `keep_bindings: ["secret_text"]`) and configure `FIREBASE_WEB_API_KEY` secret (plus `FIREBASE_SA_JSON` if available/created).
  - Verify `GET https://ppt-admin-proxy.younes-ouffa.workers.dev/health` returns `200` with `ok: true`.

- [ ] **Step 6: Commit**
  ```bash
  git add ppt-admin-proxy/ tests/worker.test.mjs
  git commit -m "feat: add ppt-admin-proxy Cloudflare Worker for admin user deletion"
  ```

---

### Task 4: Auth Gate, Subject Onboarding & Sole-Admin Access Control in Vue 3 SPA

**Files:**
- Modify: `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`
- Test: `/home/ubuntu/disk/wsl/Program Progress Tracker/tests/ppt-auth-logic.test.mjs`

**Interfaces:**
- Consumes: `FIREBASE_CONFIG` from Task 1, Firestore paths/rules from Task 2, `PPT_ADMIN_PROXY_URL` (`https://ppt-admin-proxy.younes-ouffa.workers.dev`) from Task 3.
- Produces:
  - Pure helper functions/module or testable logic for email normalization (`normalizeEmail`), access state resolution (`resolveGateState(uid, accessDoc, bannedDoc, cachedAccess)`), and Firestore payload normalization.
  - Complete Vue 3 Auth Gate (`authGateState`: `loading`, `login`, `subject`, `pending`, `rejected`, `banned`, `authenticated`), top-bar Account + Admin Access controls, and Sole-Admin Access Management Modal (`Comptes` & `E-mails bannis`).

- [ ] **Step 1: Write failing unit tests in `tests/ppt-auth-logic.test.mjs`**
  - Test `normalizeEmail('  Teacher@Example.COM ') === 'teacher@example.com'`.
  - Test `resolveGateState` for:
    - Bootstrap Admin UID `o7Y0i3dIobPnKOUA8jG7YyYsh6r1` → always `'authenticated'` (even if `bannedDoc` or missing `teachingSubject`).
    - Banned non-admin email → `'banned'` with reason.
    - Rejected non-admin → `'rejected'`.
    - Approved non-admin missing `teachingSubject` → `'subject'`; with `teachingSubject` → `'authenticated'`.
    - Pending non-admin missing `teachingSubject` → `'subject'`; with `teachingSubject` → `'pending'`.
    - Offline fallback using `cachedAccess` (`status: 'approved'`, `teachingSubject: 'الرياضيات'`) → `'authenticated'`, while uncached offline user → `'login'` / error.
  - Test `shouldSeedStarterData({ classesCount, nodesCount, classesLoaded, nodesLoaded })` returns `true` only when both `classesLoaded` and `nodesLoaded` are `true` and both counts are `0`.

- [ ] **Step 2: Run tests to verify they fail**
  - Run: `node --test tests/ppt-auth-logic.test.mjs`
  - Expected: FAIL (`ppt-auth-logic` helpers not defined/extracted yet).

- [ ] **Step 3: Update `Suivi Pédagogique - Gestion de Classe.html` with PPT-styled Auth Gate, Onboarding, Firestore Sync & Sole-Admin Modal**
  - Embed `FIREBASE_CONFIG`, `BOOTSTRAP_ADMIN_UID = 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'`, `PPT_ADMIN_PROXY_URL`, and `TEACHING_SUBJECTS` (19 exact Arabic specialties).
  - Switch `userCollection` / `userDoc` to `users/${uid}/${colName}` and enforce schema-compliant writes (`id`, `parentId`, `type`, `title`, `files`, `createdAt`, `updatedAt`).
  - Implement mandatory Auth Gate (`loading`, `login`, `subject`, `pending`, `rejected`, `banned`) styled with PPT's light `slate-100`/`white`/`indigo-600` `max-w-md` cards and inline SVGs, including `file://` warning banner, `Se Connecter avec Google`, collapsible Email/Password + `Mot de passe oublié ?`, real-time `onSnapshot` watchers on `banned_emails/{emailKey}` and `access_requests/{uid}`, and `ppt_access_cache_${uid}` offline cache.
  - Add top-bar Account pill/modal (`Se déconnecter`, role + `teachingSubject`) and Admin Access button with pending badge (`isAdmin` only).
  - Implement Sole-Admin Access Modal (`Comptes` & `E-mails bannis` tabs: Approve, Reject, Delete teacher + Worker `/admin/delete-user`, Ban email definitively, Manual ban, Unban) with zero multi-admin delegation buttons.
  - Extract pure auth-gate/state helpers cleanly or test them via a shared pure-JS snippet verified against the HTML script.

- [ ] **Step 4: Run unit tests, `vm.Script` syntax check, and secret scan**
  - Extract `<script>` blocks from `Suivi Pédagogique - Gestion de Classe.html` and parse each with `new vm.Script(...)`.
  - Run `node --test tests/ppt-auth-logic.test.mjs`.
  - Scan HTML for any leaked private keys/tokens (`PRIVATE KEY`, `FIREBASE_SA_JSON`, `ghp_`, `AIza` only allowed for public Firebase Web API key).
  - Expected: Syntax check PASS, unit tests PASS, zero private secret leaks.

- [ ] **Step 5: Commit**
  ```bash
  git add "Suivi Pédagogique - Gestion de Classe.html" tests/ppt-auth-logic.test.mjs
  git commit -m "feat: add mandatory Firebase auth gate and sole-admin control to PPT"
  ```

---

### Task 5: Push `Program-Progress-Tracker` Repo & Deploy Live to `ripaire.github.io/ppt`

**Files:**
- Create: `/tmp/ripaire-pages/ppt/index.html` (copy of `Suivi Pédagogique - Gestion de Classe.html`)

**Interfaces:**
- Consumes: Verified `Suivi Pédagogique - Gestion de Classe.html` from Task 4.
- Produces:
  - GitHub repository `https://github.com/ripaire/Program-Progress-Tracker` (`main` branch pushed)
  - Live page at `https://ripaire.github.io/ppt/` (`ripaire/ripaire.github.io` `main` pushed and Pages build `status: "built"`)

- [ ] **Step 1: Create GitHub repository `Program-Progress-Tracker` and push source**
  - Create repo `ripaire/Program-Progress-Tracker` via `gh repo create Program-Progress-Tracker --public --source=. --remote=origin --push` (or check network/auth and push `main`).

- [ ] **Step 2: Deploy `ppt/index.html` to `ripaire/ripaire.github.io`**
  - Copy `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html` to `/tmp/ripaire-pages/ppt/index.html`.
  - Commit and push to `origin main` in `/tmp/ripaire-pages`.

- [ ] **Step 3: Verify live deployment**
  - Check GitHub Pages build status (`gh api repos/ripaire/ripaire.github.io/pages/builds/latest`) and confirm `status: "built"`, then verify `https://ripaire.github.io/ppt/` serves HTTP 200 with the updated title/app.
