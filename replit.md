# Workspace

## Overview

PHP AI Developer — an AI-powered tool for generating complete PHP projects from natural language descriptions, similar to Replit AI but focused on PHP.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **Frontend**: React + Vite + TailwindCSS v4 + shadcn/ui
- **AI**: OpenAI via Replit AI Integrations (gpt-5.4)
- **Code editor**: Monaco Editor (`@monaco-editor/react`) — full editing with VS Code keybindings
- **Markdown rendering**: react-markdown + remark-gfm (used in chat panel)
- **ZIP archives**: archiver (used by project download endpoint)

## Artifacts

- `php-ai-dev` — Main React+Vite web app at `/`
- `api-server` — Express API server at `/api`

## Key Features

- Dashboard with project stats (total projects, files, generating, completed)
- Create PHP projects with name and description
- AI generates complete PHP project structure using gpt-5.4
- Real-time streaming code generation via SSE
- IDE-like project view with file tree + code viewer + AI chat panel
- Chat with AI to refine/iterate on generated PHP code
- **Live Preview** — boots a PHP 8.4 built-in server for the project, proxies it through Express, and renders the output in a resizable iframe panel at the bottom of the IDE
- **PHP Server Logs** — the live preview captures PHP stderr/stdout (capped at 200 lines) and exposes them via a collapsible logs panel under the preview iframe; errors highlighted red, warnings amber
- **Editable Monaco code editor** — full code editing with Save button, Ctrl/Cmd+S shortcut, dirty-state indicator, persists via `PUT /api/projects/:id/files/:fileId`
- **AI chat with Apply** — chat responses render as markdown; code blocks include "Copy" and "Apply" buttons. Apply detects the target file from preceding text and overwrites it via the file PUT endpoint
- **ZIP download** — `GET /api/projects/:id/download` streams a sanitized zip of all project files (ZIP-Slip protected, 50MB / 500-entry caps)
- **Remote database support** — projects have a per-project `databaseConfig` (sqlite | mysql | pgsql, with host/port/name/user/pass). The PHP preview server is spawned with the matching `DB_DRIVER`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS` env vars. The AI now generates a `Database.php` that always reads from these env vars (defaulting to SQLite), so swapping drivers is config-only — no regeneration. Settings dialog is the "Database" button in the header. Passwords are masked (`********`) on read.
- **File CRUD** — right-click any file or folder in the Explorer for Rename / Delete / New File. The "+" button next to "Explorer" creates a file at the project root. Backed by `POST /:id/files`, `DELETE /:id/files/:fileId`, `PATCH /:id/files/:fileId` with strict path sanitization (no `..`, absolute paths, or weird chars).
- **Apply All in chat** — when the AI message contains 2+ code blocks with detected target files, an "Apply all (N)" button appears at the top of the message and writes every block sequentially.
- **Auto-apply during streaming** — the chat endpoint parses fenced file blocks (preceded by `**path**`, `### path`, or a bare path line) on the fly as the AI streams, and writes each completed block straight to the project. Live SSE events (`status` / `file_applied` / `file_error` / `done`) drive a colored progress strip in the chat ("Created src/foo.php", "Updated views/home.php"). Code blocks inside auto-applied messages are collapsed by default with a chevron toggle, so the chat stays clean instead of dumping huge files. A single "Before AI edit" checkpoint is created the first time an actual mutation occurs in a turn (no spurious checkpoints for unchanged content), and every applied file is also pushed straight to the running PHP preview.
- **Image / screenshot input in chat** — the input bar has an attach-image button + paste-from-clipboard support (PNG/JPEG/WEBP/GIF, ≤5MB each, up to 4 per message). Images are sent as data URLs to OpenAI as multimodal content so the AI can analyze designs/screenshots/error screenshots and generate code from them. Older user images are dropped from the chat history (replaced by a "[N image attachments omitted]" marker) so the prompt stays small over long conversations. Express body limit raised to 30MB to accept the data URLs.
- **Diff preview before Apply** — every code block now also has a "Diff" button that shows a side-by-side line diff (additions in green, removals in red) with the current file contents before you commit.
- **Checkpoints (auto-rollback)** — every file mutation (create / edit / delete / rename) and every AI generation automatically saves a snapshot of all project files to the `php_checkpoints` table. The header has a "Checkpoints" button that opens a dialog listing every checkpoint (with badge by trigger: edit / create / delete / rename / generate / pre-restore / manual). Users can manually save the current state, restore any checkpoint (atomic transaction; restore itself creates a "Before restore of #N" pre-restore checkpoint), or delete checkpoints. Snapshots are capped at 50 per project (oldest pruned). Restored paths are revalidated through `isSafePath` before any DB write. The Checkpoints button is always available, even on empty projects, so an empty/broken state can be rolled back.

- **Stop streaming** — chat send button switches to a Stop button while streaming. Aborting cancels the OpenAI request server-side (via `req.on("close")` → `AbortController`) so we don't keep paying for tokens, and the partial assistant message is saved with a "(Stopped by user)" marker.
- **Preview auto-reload** — when AI auto-applies file changes, the preview iframe debounces and reloads automatically (~600ms after the last applied file).
- **Unsaved-changes guard** — switching away from a dirty file in the editor prompts before discarding edits. Browser `beforeunload` is also wired.
- **Undo last AI turn** — every assistant message that applied files shows an "Undo this turn" button that restores the pre-AI-edit checkpoint atomically.
- **Checkpoint diff preview** — checkpoints dialog rows are expandable; clicking the chevron shows added / removed / modified files vs. current state before deciding to restore.
- **Hardened PHP preview** — the `php -S` subprocess runs with `disable_functions=exec,shell_exec,passthru,proc_open,popen,system,...`, `max_execution_time=10`, `memory_limit=128M`, `expose_php=Off`, `allow_url_fopen=Off`, `allow_url_include=Off`, and a scrubbed env (only `PATH`, `LANG`, `HOME`=tempdir, and explicit `DB_*` vars — no `SESSION_SECRET`, `DATABASE_URL`, etc. leak in).
- **Encrypted DB passwords at rest** — project `databaseConfig.pass` is encrypted with AES-256-GCM (key derived via HKDF from `APP_ENCRYPTION_KEY` or `SESSION_SECRET`) before persisting; decrypted only when spawning the PHP process. Legacy plaintext rows still work and re-encrypt on next save.
- **Optimistic-concurrency on file save** — `PUT /:id/files/:fileId` accepts an `ifUnchangedSince` body field (the editor's last-known `updatedAt`); returns 409 + the current server content if the file moved on (e.g. AI auto-applied during your edit).
- **Grouped error logs** — preview log endpoint returns `errorGroups: [{level, sample, count, firstSeen, lastSeen}]` alongside raw lines, deduping repeated PHP errors by message+file+line so a stuck loop shows once with a count instead of flooding the panel.
- **Pagination** — `GET /:id/checkpoints?limit&before=<id>` returns the newest `limit` checkpoints older than `before` (default 50) for cheap infinite-scroll.

## DB Schema

- `conversations` — AI chat conversations
- `messages` — chat messages (user/assistant)
- `php_projects` — PHP projects (id `serial` PK + opaque `slug varchar(22)` for shareable URLs that don't leak project counts)
- `php_files` — individual files per project
- `php_checkpoints` — full file-snapshot rollback points per project (auto-created on every mutation, manual save also supported)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
