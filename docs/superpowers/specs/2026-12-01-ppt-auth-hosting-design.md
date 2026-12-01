# PPT (Suivi Pédagogique) — Auth, Access Control, Firebase & GitHub Pages Design

**Date:** 2026-12-01
**Target URL:** `https://ripaire.github.io/ppt/`
**Source HTML:** `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html`
**Reference Auth/Control System:** `/home/ubuntu/Desktop/attendance/`

---

## 1. Intent & Why

Deploy **Suivi Pédagogique - Gestion de Classe** as a live web app at `ripaire.github.io/ppt` backed by its own dedicated Firebase project (**PPT**) so teachers can securely store their pedagogical documents (PDF, Word, Excel), organize their curriculum hierarchy (`Trimestre → Projet → Séquence → Séance`), and track per-class teaching progress across devices.

Because the app is publicly reachable on GitHub Pages, access must be gated behind the same authentication, onboarding, approval, and definitive-ban control flow used in `attendance`—adapted to **two strict roles only (`admin` and `teacher`)** with no multi-admin delegation logic—and styled natively in PPT's light, mobile-first Vue 3 + Tailwind design language.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Standalone GitHub Pages deployment:** Host the compiled single-file Vue 3 app at `ripaire.github.io/ppt/index.html` while keeping `/home/ubuntu/disk/wsl/Program Progress Tracker/Suivi Pédagogique - Gestion de Classe.html` as the canonical workspace source file.
- **Dedicated Firebase project (`PPT`):** Create a new separate Firebase project (display name `PPT`, project ID e.g. `ppt-ripaire`, Firestore in `eur3`) with Google Sign-In and Email/Password authentication enabled.
- **Two-role access control (`admin` / `teacher`):**
  - Hardcoded sole Admin UID: `o7Y0i3dIobPnKOUA8jG7YyYsh6r1` (same account as `attendance`).
  - All other users register with `role: 'teacher'` and `status: 'pending'`.
  - No delegated-admin promotion/demotion UI or rules.
- **Full `attendance` auth & moderation lifecycle:**
  - Google OAuth (`Se Connecter avec Google`) + collapsible Email/Password login, registration, and password reset (`Mot de passe oublié ?`).
  - One-time Arabic teaching-subject onboarding (`Matière enseignée · المادة`, same 19 specialties).
  - Real-time `onSnapshot` listeners on `banned_emails/{emailKey}` and `access_requests/{uid}` enforcing immediate lock/sign-out if status changes or account is deleted/banned.
  - Sole-Admin Access Management Modal (`Comptes` & `E-mails bannis` tabs): approve/reject pending teachers, delete teacher completely (Firestore subcollections + `access_requests/{uid}` + Firebase Auth account via Cloudflare Worker), ban email definitively, manually ban an email, and unban an email.
- **PPT Visual Design Language:** Keep PPT's light `slate-50`/`slate-100`/`white` surfaces, `indigo-600` primary accent, `Inter` font, `max-w-md` mobile-first app shell, `rounded-2xl`/`rounded-3xl` cards, and clean Heroicon-style inline SVGs (no dark-mode shell or Font Awesome dependency).

### Non-Goals
- Multi-admin role delegation (`Administration` / `setUserRole` promotion/demotion).
- AI table scanning / OCR endpoints from `attendance` (PPT does not scan rosters).
- Shared/cross-teacher public curriculum browsing (each approved teacher's classes, curriculum nodes, attachments, and progress remain strictly isolated under `users/{uid}/...`).
- Rewriting PPT from Vue 3 single-file HTML into a multi-file bundler project.

### Anti-Goals
- Letting unauthenticated, pending, rejected, or banned users read or write Firestore data.
- Packing PPT's per-séance attachments (`<= 450 KB` base64 files) into a single `attendance_db` JSON blob (which would hit Firestore's 1 MB document limit).
- Exposing Firebase Service Account keys or private secrets in client HTML, `wrangler.toml`, or git commits.

---

## 3. Constraints

1. **Single-file Vue 3 + Tailwind CDN HTML:** All HTML, CSS, and Vue 3 (`<script type="module">`) logic lives inside `Suivi Pédagogique - Gestion de Classe.html`, copied to `/tmp/ripaire-pages/ppt/index.html` for deployment.
2. **Firebase SDK Consistency:** PPT already uses Firebase Modular SDK v11.6.1 (`firebase-app.js`, `firebase-auth.js`, `firebase-firestore.js`). Keep Modular v11.6.1 and add `GoogleAuthProvider`, `signInWithPopup`, `signInWithRedirect`, `signInWithEmailAndPassword`, `createUserWithEmailAndPassword`, `sendPasswordResetEmail`, `signOut`, `onAuthStateChanged`, `getDocs`, `serverTimestamp`, `writeBatch` as needed.
3. **Sole Admin Identity:** Only `uid === 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'` has admin privileges (both in client UI and in `firestore.rules` + Cloudflare Worker).
4. **Cloudflare Worker Secret Hygiene:** Keep `FIREBASE_WEB_API_KEY` and `FIREBASE_SA_JSON` strictly as Cloudflare Worker Secrets on the dedicated Worker (`ppt-admin-proxy`). Always pass `keep_bindings: ["secret_text"]` if updating via Cloudflare API, or deploy with Wrangler without wiping secrets.
5. **Firebase Deploy Pitfall:** Never deploy Firestore rules with `only: "firestore:rules"`; always deploy with `only: "firestore"` and verify live rules with `firebase_get_security_rules`.

---

## 4. Approaches Considered

- **Approach 1: Vue 3 Single-File SPA + New `PPT` Firebase Project (Client-side Firestore purge only)**
  - Cleanest infrastructure (no Cloudflare Worker), but clicking "Supprimer" in the Admin modal only deletes Firestore documents and cannot remove the Firebase Auth account entry.
- **Approach 2 (Selected, simplified to 2 roles): Vue 3 Single-File SPA + New `PPT` Firebase Project + Dedicated Cloudflare Worker (`ppt-admin-proxy`)**
  - Adds a lightweight Cloudflare Worker exposing `GET /health` and `POST /admin/delete-user` (verified via Firebase ID token + `FIREBASE_SA_JSON` RS256 OAuth JWT calling `identitytoolkit.googleapis.com/v1/projects/<PPT_PROJECT_ID>/accounts:delete`), matching `attendance`'s complete user deletion capability while omitting `attendance`'s multi-admin delegation logic.

---

## 5. Architecture & Detailed Design

### 5.1 Firebase Project (`PPT`) & Auth Configuration
- **Project:** Create a new Firebase project with display name `PPT` and globally unique ID `ppt-ripaire` (or closest available `ppt-ripaire-*` if taken), register Web App `PPT`, and provision Cloud Firestore `(default)` in `eur3`.
- **Auth Providers:** Enable **Google** (`supportEmail: business.ripaire@gmail.com`) and **Email/Password** in Firebase Auth.
- **Authorized Domains:** Ensure `ripaire.github.io`, `localhost`, `127.0.0.1`, and `<projectId>.firebaseapp.com` are authorized.
- **Hardcoded Public Web Config & Mandatory Auth Gate:** Embed the generated `FIREBASE_CONFIG` directly in `Suivi Pédagogique - Gestion de Classe.html` (replacing the `__firebase_config` sandbox check). Never bypass the Auth Gate into an unauthenticated `Mode local`:
  - If opened via `file://`, stay on the login card and display the `file://` warning banner (Google Sign-In requires `http(s)://`, while Email/Password sign-in remains usable).
  - If Firebase fails to load/initialize, stay on the login card and display the error message.
  - If offline while already signed in, allow previously approved teachers to pass the gate using a cached `localStorage` access record (`ppt_access_cache_${uid}`), syncing when back online.

### 5.2 Firestore Data Model & Security Rules (`/home/ubuntu/disk/wsl/Program Progress Tracker/firestore.rules`)

All user workspace collections move from `artifacts/{appId}/users/{uid}/...` to clean top-level `users/{uid}/...` paths:

1. **`access_requests/{uid}`**
   - Required fields (8):
     - `uid` (`string`, `== uid`, `1..128`)
     - `email` (`string`, `0..254`)
     - `displayName` (`string`, `0..120`)
     - `photoUrl` (`string`, `0..500`)
     - `status` (`'pending' | 'approved' | 'rejected'`)
     - `role` (`'teacher' | 'admin'`)
     - `requestedAt` (`timestamp`, `== request.time` on create, immutable on update)
     - `updatedAt` (`timestamp`, `== request.time`)
   - Optional field (1):
     - `teachingSubject` (`''` or one of the 19 exact Arabic specialties)
   - Permissions:
     - `read`: `isOwner(uid) || isAdmin()`
     - `create`: `isAdmin()` (any valid record) OR `isOwner(uid) && !isBannedUser() && status == 'pending' && role == 'teacher' && requestedAt == request.time`
     - `update`: `isAdmin()` (with `uid`, `requestedAt` immutable, and `role` cannot be promoted to `'admin'` for non-admin UIDs) OR `isOwner(uid)` one-time `teachingSubject` assignment (`!isBannedUser()`, prior `teachingSubject` missing or `''`, `affectedKeys().hasOnly(['teachingSubject', 'updatedAt'])`, valid non-empty subject, immutable `uid`/`requestedAt`/`status`/`role`).
     - `delete`: `isAdmin()` only.

2. **`banned_emails/{emailKey}`** (`emailKey` = lowercase trimmed email)
   - Required & allowed fields (6): `email` (`== emailKey`, lowercase, `3..254`), `displayName` (`0..120`), `originalUid` (`0..128`), `reason` (`0..250`), `bannedByUid` (`== request.auth.uid`), `bannedAt` (`request.time`).
   - `read`: `isAdmin()` OR signed-in user where `request.auth.token.email.lower() == emailKey`.
   - `create`, `update`, `delete`: `isAdmin()` only.

3. **`users/{uid}/classes/{classId}`**
   - Allowed/required fields: `id` (`== classId`, `1..128`), `name` (`1..120`), `filiere` (`0..80`), `createdAt` (`int >= 0`).
   - `read`, `delete`: `(isOwner(uid) && isApprovedUser()) || isAdmin()`
   - `create`, `update`: `isOwner(uid) && isApprovedUser()` + field schema validation.

4. **`users/{uid}/nodes/{nodeId}`** (Trimestres, Projets, Séquences, Séances + shared attachments)
   - Allowed/required fields: `id` (`== nodeId`, `1..128`), `parentId` (`null` or `string 1..128`), `type` (`'trimestre' | 'projet' | 'sequence' | 'seance'`), `title` (`1..200`), `files` (`list`, size `<= 25`), `createdAt` (`int >= 0`).
   - `read`, `delete`: `(isOwner(uid) && isApprovedUser()) || isAdmin()`
   - `create`, `update`: `isOwner(uid) && isApprovedUser()` + field schema validation.

5. **`users/{uid}/progress/{progressId}`** (Per-class status & stopping-point note)
   - Allowed/required fields: `id` (`== progressId`, `1..256`), `classId` (`1..128`), `seanceId` (`1..128`), `status` (`'todo' | 'in_progress' | 'done'`), `note` (`0..5000`), `updatedAt` (`int >= 0`).
   - `read`, `delete`: `(isOwner(uid) && isApprovedUser()) || isAdmin()`
   - `create`, `update`: `isOwner(uid) && isApprovedUser()` + field schema validation.

6. **Role Helpers in `firestore.rules`:**
   - `isAdmin()` is strictly `isAuthenticated() && request.auth.uid == 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'`.
   - `isBannedUser()` checks `request.auth.uid != 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'` and `exists(/databases/$(database)/documents/banned_emails/$(request.auth.token.email.lower()))`.
   - `isApprovedUser()` checks `isAdmin() || (!isBannedUser() && exists(access_requests/{uid}) && status == 'approved')`.

### 5.3 Auth Gate, Onboarding & Admin Modal UI (PPT Design Language)

All new screens and modals live inside Vue 3 templates using PPT's exact visual tokens (`bg-slate-100`/`bg-slate-50`, `bg-white rounded-3xl shadow-xl/2xl border border-slate-200/80`, `indigo-600` primary buttons, `emerald` approved/synced badges, `amber` pending badges, `rose` reject/ban/delete actions, `Inter` font, inline SVGs):

1. **Auth Gate (`authGateState`: `'loading' | 'login' | 'subject' | 'pending' | 'rejected' | 'banned' | 'authenticated'`)**
   - Centered `max-w-md` card inside the same `min-h-screen bg-slate-100` shell, topped with PPT's indigo book icon + **Suivi Pédagogique** branding.
   - **`login`:** `file://` warning banner (when applicable), prominent `Se Connecter avec Google` button (official 4-color Google SVG + crisp white/slate border), inline error alert box, and collapsible `<details>` for Email/Password (`Connexion` / `Créer un compte` pill toggle + `Mot de passe oublié ?`).
   - **`subject`:** One-time 2-column RTL Arabic grid (`dir="rtl"`) for the 19 specialties, `Quitter` + `Confirmer et continuer` buttons. (Admin UID `o7Y0i3dIobPnKOUA8jG7YyYsh6r1` bypasses `subject` and `pending` automatically and ensures its own `access_requests/{uid}` doc exists with `role: 'admin'`, `status: 'approved'`.)
   - **`pending` / `rejected` / `banned`:** Clean status cards showing signed-in email, optional chosen subject pill (`pending`), ban reason (`banned`), `Vérifier` refresh + `Déconnexion` / `Changer de compte` buttons.

2. **Authenticated Top Header Integration**
   - Keep the existing `Suivi Pédagogique` title and live sync badge (`Synchronisé` / `Chargement...`), and add a compact right-side action cluster in the top bar:
     - **Admin button** (visible only when `isAdmin`): shield/users icon button opening the Admin Access Modal, with an indigo/amber counter pill when `pendingCount > 0`.
     - **Account button**: user avatar/initials pill opening a clean Account popover/modal showing user name, email, role badge (`Administrateur` or `Enseignant` + `teachingSubject`), and `Se déconnecter`.

3. **Admin Access Management Modal (`isAdmin` only)**
   - Styled as PPT's bottom-sheet/centered `rounded-3xl` white modal (`max-w-md`), with segmented pill tabs **`Comptes (N)`** and **`E-mails bannis (N)`**.
   - **`Comptes` tab:** Lists all `access_requests` sorted with `pending` first, showing avatar/initials, display name, email, `teachingSubject` badge, and status pill (`En attente` / `Approuvé` / `Refusé` / `Admin`). Per-teacher actions (disabled/hidden for the admin's own row):
     - **Approuver** / **Refuser**
     - **Supprimer** (confirmation modal → purges `users/{uid}/classes`, `nodes`, `progress`, `access_requests/{uid}` + calls `POST /admin/delete-user` on `ppt-admin-proxy`)
     - **Bannir** (confirmation modal → writes `banned_emails/{emailKey}` + purges Firestore & Auth account)
   - **`E-mails bannis` tab:** Manual ban form (`email` + optional `motif`) and list of banned emails with `Débannir` action.

4. **Starter Data Seeding Behavior**
   - Preserve `seedInitialData()` on first login for an approved user whose `classes` and `nodes` collections are both empty, guarding against race conditions until initial `classes` + `nodes` snapshots resolve.

### 5.4 Cloudflare Worker (`ppt-admin-proxy`)
- Workspace location: `/home/ubuntu/disk/wsl/Program Progress Tracker/ppt-admin-proxy/` (`worker.js` + `wrangler.toml`).
- Routes:
  - `OPTIONS *` — CORS preflight allowing `https://ripaire.github.io`, `http(s)://localhost(:port)`, `http(s)://127.0.0.1(:port)`.
  - `GET /health` — Returns `{ ok: true, projectId, keysConfigured: { firebaseWebApiKey, serviceAccount } }`.
  - `POST /admin/delete-user` —
    1. Verifies caller's Firebase Bearer ID token via `identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_WEB_API_KEY}`.
    2. Requires `callerUid === 'o7Y0i3dIobPnKOUA8jG7YyYsh6r1'` (`403` otherwise) and valid non-admin `targetUid` (`400` otherwise).
    3. If `FIREBASE_SA_JSON` is configured, mints RS256 OAuth2 JWT (`https://www.googleapis.com/auth/identitytoolkit`) and calls `identitytoolkit.googleapis.com/v1/projects/<PPT_PROJECT_ID>/accounts:delete`. If `FIREBASE_SA_JSON` is not yet configured, returns `{ ok: true, deletedAuth: false, reason: 'service_account_not_configured' }` cleanly so Firestore deletion still succeeds.

### 5.5 Deployment & Verification
- Deploy `firestore.rules` via `firebase_deploy` (`only: "firestore"`) + verify via `firebase_get_security_rules`.
- Deploy `ppt-admin-proxy` via Wrangler/Cloudflare API with secrets (`FIREBASE_WEB_API_KEY`, and `FIREBASE_SA_JSON` once service account key is created/provided).
- Copy validated `Suivi Pédagogique - Gestion de Classe.html` to `/tmp/ripaire-pages/ppt/index.html`, commit, and push to `origin main` of `ripaire/ripaire.github.io` (verifying Pages build status).
- Initialize git in `/home/ubuntu/disk/wsl/Program Progress Tracker` and push source files (`Suivi Pédagogique - Gestion de Classe.html`, `firestore.rules`, `firebase.json`, `.firebaserc`, `ppt-admin-proxy/`, `docs/`) to a new GitHub repository (`ripaire/Program-Progress-Tracker`).
- Run Node `vm.Script` syntax checks on extracted `<script>` blocks and `worker.js`, and scan for leaked secrets before commit.

---

## 6. Left to Builder (Implementation Plan Phase)
- Exact CSS/HTML markup structure for the Vue auth cards and Admin modal inside `Suivi Pédagogique - Gestion de Classe.html`.
- Exact error-message French translations for Firebase Auth error codes (`auth/wrong-password`, `auth/email-already-in-use`, `auth/popup-closed-by-user`, etc.).
- Checking whether `firebase_create_project` or `gcloud` / Cloudflare API requires any interactive step (e.g., GCP service account JSON generation for `FIREBASE_SA_JSON` or GitHub push if DNS/network requires manual fallback).
