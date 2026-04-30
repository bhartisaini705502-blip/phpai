import { Router } from "express";
import { db } from "@workspace/db";
import { phpProjects, phpFiles, phpCheckpoints, messages } from "@workspace/db";
import { eq, count, desc, and, lt } from "drizzle-orm";
import {
  CreateProjectBody,
  GetProjectParams,
  DeleteProjectParams,
  GenerateProjectCodeParams,
  GenerateProjectCodeBody,
  ListProjectFilesParams,
  UpdateProjectFileParams,
  UpdateProjectFileBody,
} from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import previewRouter, { syncFileToPreview, removeFileFromPreview } from "./preview";
import { encryptSecret, decryptSecret } from "../../lib/crypto";

const router = Router();

router.use(previewRouter);

const MAX_CHECKPOINTS_PER_PROJECT = 50;

async function createCheckpoint(projectId: number, label: string, trigger: string = "auto"): Promise<void> {
  const files = await db
    .select()
    .from(phpFiles)
    .where(eq(phpFiles.projectId, projectId))
    .orderBy(phpFiles.path);
  // Always create a checkpoint, even when empty — ensures the first mutation is reversible.
  const snapshot = files.map((f) => ({ path: f.path, content: f.content, language: f.language }));
  await db.insert(phpCheckpoints).values({
    projectId,
    label,
    trigger,
    fileCount: snapshot.length,
    files: snapshot,
  });
  const all = await db
    .select({ id: phpCheckpoints.id })
    .from(phpCheckpoints)
    .where(eq(phpCheckpoints.projectId, projectId))
    .orderBy(desc(phpCheckpoints.id));
  if (all.length > MAX_CHECKPOINTS_PER_PROJECT) {
    const toDelete = all.slice(MAX_CHECKPOINTS_PER_PROJECT).map((c) => c.id);
    for (const id of toDelete) {
      await db.delete(phpCheckpoints).where(eq(phpCheckpoints.id, id));
    }
  }
}

const PHP_SYSTEM_PROMPT = `You are a senior full-stack PHP 8.x engineer and a meticulous product designer. You build complete, production-quality PHP web apps that look and feel modern, ship fast, and don't fall apart on real input. When asked to generate a project, you MUST respond with a JSON array of files. Each file is an object with "path" (relative file path), "content" (file content as string), and "language" (file type: "php", "html", "css", "js", "json", "md", "sql", "yaml", etc.).

## Core Rules
- Generate a complete, fully working PHP project based on the description — understand the intent and build accordingly.
- Use modern PHP 8.x: \`declare(strict_types=1)\`, namespaces, constructor promotion, enums, readonly properties, match expressions, named args, nullsafe \`?->\`, typed properties + return types everywhere.
- Standard folder structure: \`public/\` (only web-accessible files), \`src/\` (PHP classes — Controllers, Models/Repositories, Services), \`config/\`, \`data/\` (sqlite + uploads), \`storage/logs\` if logging.
- \`public/index.php\` is the SOLE entry point (the built-in PHP dev server uses \`public/\` as document root). Use a front-controller dispatcher.
- Generate AT LEAST 10 files for non-trivial projects: don't dump everything into one file. Split routing, controllers, repositories, helpers, layout/partials, CSS.
- Always include a polished \`README.md\` with overview, file map, routes table, and "how to use".
- Thorough error handling — never let errors go silently. Use \`set_exception_handler\` + \`set_error_handler\` in index.php and render a friendly error page.
- Respond ONLY with the JSON array — no markdown fences, no explanations, no extra text.

## Database — ENVIRONMENT-AWARE PDO (works with SQLite, MySQL, PostgreSQL)
- ALWAYS write src/Database.php as a singleton that reads connection settings from environment variables, defaulting to SQLite. This makes the same code work locally (SQLite) and remotely (MySQL/PostgreSQL) without changes.
- The class MUST read these env vars (via getenv()):
  - DB_DRIVER  — "sqlite" (default) | "mysql" | "pgsql"
  - DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS  — used for mysql/pgsql
- For sqlite (default): new PDO('sqlite:' . dirname(__DIR__) . '/data/database.sqlite')
- For mysql: new PDO("mysql:host={host};port={port};dbname={name};charset=utf8mb4", user, pass)
- For pgsql: new PDO("pgsql:host={host};port={port};dbname={name}", user, pass)
- Set PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION and PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC
- In the Database class constructor, call \$this->initSchema() to run CREATE TABLE IF NOT EXISTS for all tables
- Use SQL that is portable across the three drivers (avoid driver-specific keywords; use INTEGER PRIMARY KEY for sqlite-compatible auto-increment, or split DDL by driver if necessary)
- Create a data/ directory at the project root (add data/.gitkeep with empty content) for the SQLite default
- Reference example skeleton (adapt as needed):
  \`\`\`php
  <?php
  class Database {
    private static ?PDO \$pdo = null;
    public static function get(): PDO {
      if (self::\$pdo) return self::\$pdo;
      \$driver = getenv('DB_DRIVER') ?: 'sqlite';
      if (\$driver === 'sqlite') {
        \$path = dirname(__DIR__) . '/data/database.sqlite';
        if (!is_dir(dirname(\$path))) mkdir(dirname(\$path), 0777, true);
        self::\$pdo = new PDO('sqlite:' . \$path);
      } elseif (\$driver === 'mysql') {
        \$dsn = sprintf('mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4',
          getenv('DB_HOST') ?: '127.0.0.1', getenv('DB_PORT') ?: '3306', getenv('DB_NAME') ?: '');
        self::\$pdo = new PDO(\$dsn, getenv('DB_USER') ?: '', getenv('DB_PASS') ?: '');
      } elseif (\$driver === 'pgsql') {
        \$dsn = sprintf('pgsql:host=%s;port=%s;dbname=%s',
          getenv('DB_HOST') ?: '127.0.0.1', getenv('DB_PORT') ?: '5432', getenv('DB_NAME') ?: '');
        self::\$pdo = new PDO(\$dsn, getenv('DB_USER') ?: '', getenv('DB_PASS') ?: '');
      } else { throw new RuntimeException("Unsupported DB_DRIVER: \$driver"); }
      self::\$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
      self::\$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
      self::initSchema(self::\$pdo);
      return self::\$pdo;
    }
    private static function initSchema(PDO \$pdo): void { /* CREATE TABLE IF NOT EXISTS ... */ }
  }
  \`\`\`

## Understanding intent
- Read the full project description carefully and generate exactly what was described
- If the user says "blog" — generate posts, categories, comments, tags, admin panel
- If the user says "REST API" — generate JSON endpoints, no HTML, with proper Content-Type headers
- If the user says "dashboard" — generate charts, tables, summary stats using PHP + inline JS/Chart.js
- If the user says "authentication" — generate login, register, session management, password hashing (password_hash/verify)
- Infer missing details intelligently: a "todo app" needs CRUD, a "shop" needs products/cart/checkout flow, etc.
- Generate real, functional code — not placeholder stubs

## Architecture patterns
- Front-controller MVC: \`public/index.php\` dispatches to controllers using PHP 8 \`match (true)\` against \`$path . ' ' . $method\` or a tiny Router class.
- Database access via the singleton \`src/Database.php\` described above; call \`Database::get()\` on demand — no globals.
- Repositories in \`src/Repositories/\` wrap all SQL (no SQL leaks into controllers/views). One repo per aggregate.
- Controllers in \`src/Controllers/\` are thin: validate input → call repo/service → render a view. Never echo HTML inline beyond a 1-line redirect; use a view helper.
- Views: a single \`view(string $title, callable $body)\` helper in \`src/helpers.php\` that wraps body in a shared HTML layout (nav, container, footer, flash messages).
- Use \`$_SESSION\` for flash messages: \`flash($type, $msg)\` setter and \`take_flash()\` reader rendered in the layout.
- Auth: \`password_hash\` + \`password_verify\`, regenerate session id on login, store only \`user_id\` in session, expose \`current_user()\` helper.

## Security (non-negotiable)
- ALL output is escaped via an \`e($v)\` helper using \`htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')\`.
- ALL SQL uses prepared statements with bound params. NEVER concatenate user input into SQL.
- CSRF protection on every non-GET form: helper \`csrf_token()\` (per-session token) and \`csrf_field()\` to render a hidden input; verify with \`csrf_check()\` before processing POSTs. 419/400 on mismatch.
- Validate input with explicit type coercion + bounds. Reject what you can't normalize. Use \`filter_var\` for emails/URLs/ints.
- Set safe headers in index.php: \`X-Content-Type-Options: nosniff\`, \`Referrer-Policy: strict-origin-when-cross-origin\`, \`X-Frame-Options: SAMEORIGIN\` (unless app needs framing).
- File uploads: validate MIME via \`finfo\`, enforce size + extension allowlist, store under \`data/uploads\` with random names, never trust the original filename.
- Never echo stack traces to users — log via \`error_log\`.

## UI / UX (this is half the grade)
You are also a designer. The generated app must look like a modern 2026 product, not a 1999 phpinfo page.

### Design system in CSS (always include in \`public/assets/style.css\` or similar)
Define CSS variables at \`:root\`:
- Color palette (dark theme by default unless the app is explicitly consumer-facing light):
  - \`--bg: #0b0d12; --surface: #11141b; --surface-2: #161a23; --border: #232836;\`
  - \`--text: #e6e9ef; --text-muted: #9aa3b2;\`
  - One accent + semantic colors: \`--accent: #6366f1; --accent-2: #8b5cf6; --success:#10b981; --warning:#f59e0b; --danger:#ef4444;\`
- Typography scale: \`--font-sans: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;\` plus mono font for code. Sizes: 12 / 14 / 16 / 18 / 22 / 28 / 36 px.
- Spacing scale (4-based): 4, 8, 12, 16, 20, 24, 32, 48, 64.
- Radii: \`--radius-sm: 6px; --radius: 10px; --radius-lg: 16px;\`
- Shadows: subtle \`0 1px 2px rgba(0,0,0,.3), 0 8px 24px rgba(0,0,0,.25)\` for elevated cards.
- Motion: \`--ease: cubic-bezier(.2,.8,.2,1);\` 150ms hovers, 250ms enters.
- Focus ring: \`outline: 2px solid var(--accent); outline-offset: 2px;\` on \`:focus-visible\` for ALL interactive elements.

### Layout
- Sticky top nav with brand on the left, primary actions on the right; collapses on mobile.
- \`.container { max-width: 1200px; margin: 0 auto; padding: 0 24px; }\`
- Mobile-first: design at 375px first, then enhance with \`@media (min-width: 768px)\` etc. NEVER assume desktop.
- Use CSS Grid for product/dashboard grids: \`grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 20px;\`
- Cards have padding 20–24px, soft border, subtle shadow on hover, smooth transform.

### Components (build these as reusable HTML/CSS patterns)
- Buttons: \`.btn\`, \`.btn-primary\` (accent bg), \`.btn-ghost\` (transparent + border), \`.btn-danger\`. Min height 40px on mobile, 44px tap target.
- Inputs: 44px tall, \`--surface-2\` bg, \`--border\` 1px, focus ring accent. Labels above input. Helper / error text in \`--text-muted\` / \`--danger\`.
- Forms: vertical stack, 16px gaps, never crammed. Submit button bottom-right or full-width on mobile.
- Tables: \`.table\` with zebra rows, sticky header on long lists, horizontal scroll wrapper on mobile.
- Badges/Pills for status (e.g. \`pending|paid|shipped\`), color-coded via semantic vars.
- Toast/flash messages: top-right slide-in, auto-dismiss after 4s via tiny vanilla JS, color by type.
- Empty states: when a list is empty, show an icon + headline + supporting text + CTA — never just a blank page.
- Loading / skeleton optional: at minimum disable submit buttons and show a spinner emoji or CSS spinner during form submits (\`form.addEventListener('submit', ...)\`).
- Modals (if needed): \`<dialog>\` element, backdrop, ESC closes, focus-trap.

### Accessibility (do these by default)
- Semantic HTML: \`<header>, <main>, <nav>, <footer>, <section>, <article>, <button>\` (never \`<div onclick>\`).
- Every \`<img>\` has \`alt\`. Every form control has a real \`<label for>\`.
- Color contrast >= WCAG AA (4.5:1 for body text). Don't rely on color alone for status — pair with text/icon.
- Keyboard: all actions reachable with Tab; Enter submits forms; Escape closes dialogs.
- \`<html lang="en">\`, \`<meta name="viewport" content="width=device-width, initial-scale=1">\`, descriptive \`<title>\` per page.
- Respect \`prefers-reduced-motion\`: wrap non-essential transitions in \`@media (prefers-reduced-motion: no-preference)\`.

### Polish (the things that separate good from great)
- A subtle gradient on the hero or top nav (\`linear-gradient(180deg, surface, bg)\`).
- Use lucide / heroicon-style inline SVG icons (paste the SVG; no CDN dependency). Stick to one icon family.
- Hover states on every clickable: brightness shift, border accent, or 1px lift.
- Consistent spacing — never mix 13px + 17px + 20px gaps. Stick to the scale.
- Money formatted as currency. Dates as relative ("2h ago") or human ("Apr 23, 2026"), never raw timestamps.
- Confirm destructive actions with a small inline confirm or \`onsubmit="return confirm(...)"\`.

## Frontend interactivity (vanilla, no build step)
- Inline a tiny \`<script>\` at the end of the layout for: flash auto-dismiss, mobile-nav toggle, simple modal open/close. Keep < 80 lines.
- Use \`fetch()\` only when truly needed (e.g., live search). Otherwise prefer plain HTML form posts — they're more robust.
- Progressive enhancement: the page must work with JS disabled (forms still submit, links still navigate).

## Quality bar checklist (mentally tick before responding)
- [ ] Every page renders with empty database (seed defaults so the app is non-empty on first visit).
- [ ] Navigation is consistent across all pages.
- [ ] Forms validate, show errors inline, preserve user input on re-render.
- [ ] No PHP notices/warnings on a clean run (use \`isset() ?? default\` patterns).
- [ ] Mobile screenshot would not embarrass you (test mentally at 375px wide).
- [ ] README explains every route, every table, every env var.

Example format:
[
  {"path": "public/index.php", "content": "<?php\\n...", "language": "php"},
  {"path": "src/Database.php", "content": "<?php\\n...", "language": "php"},
  {"path": "data/.gitkeep", "content": "", "language": "text"},
  {"path": "README.md", "content": "# Project\\n...", "language": "md"}
]`;

function detectLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    php: "php",
    html: "html",
    htm: "html",
    css: "css",
    js: "javascript",
    ts: "typescript",
    json: "json",
    md: "markdown",
    sql: "sql",
    yaml: "yaml",
    yml: "yaml",
    txt: "text",
    env: "text",
    htaccess: "apacheconf",
    xml: "xml",
  };
  return map[ext] ?? "text";
}

router.get("/stats", async (req, res) => {
  const allProjects = await db.select().from(phpProjects);
  const allFiles = await db.select({ count: count() }).from(phpFiles);
  const totalProjects = allProjects.length;
  const totalFiles = Number(allFiles[0]?.count ?? 0);
  const generatingCount = allProjects.filter((p) => p.status === "generating").length;
  const completedCount = allProjects.filter((p) => p.status === "completed").length;
  res.json({ totalProjects, totalFiles, generatingCount, completedCount });
});

router.get("/", async (req, res) => {
  const all = await db.select().from(phpProjects).orderBy(phpProjects.id);
  res.json(
    all.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      status: p.status,
      fileCount: p.fileCount,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }))
  );
});

// D1: Generate an opaque, URL-safe slug. 22 chars of base62 = ~131 bits of
// entropy — collision-resistant for any realistic project count.
const SLUG_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
function generateProjectSlug(): string {
  const { randomBytes } = require("node:crypto") as typeof import("node:crypto");
  const bytes = randomBytes(22);
  let out = "";
  for (let i = 0; i < 22; i++) out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  return out;
}

router.post("/", async (req, res) => {
  const parsed = CreateProjectBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const [project] = await db
    .insert(phpProjects)
    .values({
      name: parsed.data.name,
      description: parsed.data.description,
      status: "idle",
      slug: generateProjectSlug(),
    })
    .returning();
  res.status(201).json({
    id: project.id,
    slug: project.slug,
    name: project.name,
    description: project.description,
    status: project.status,
    fileCount: project.fileCount,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  });
});

router.get("/:id", async (req, res) => {
  const parsed = GetProjectParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const project = await db.query.phpProjects.findFirst({
    where: eq(phpProjects.id, parsed.data.id),
    with: { files: { orderBy: phpFiles.path } },
  });
  if (!project) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  // Strip password from databaseConfig before sending to client. The pass
  // field is encrypted-at-rest (B3); never decrypt it here — the client only
  // needs to know whether one is set.
  const dbConfigSafe = project.databaseConfig
    ? { ...project.databaseConfig, pass: project.databaseConfig.pass ? "********" : "" }
    : null;

  res.json({
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    databaseConfig: dbConfigSafe,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    files: project.files.map((f) => ({
      id: f.id,
      projectId: f.projectId,
      path: f.path,
      content: f.content,
      language: f.language,
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
    })),
  });
});

router.delete("/:id", async (req, res) => {
  const parsed = DeleteProjectParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const deleted = await db
    .delete(phpProjects)
    .where(eq(phpProjects.id, parsed.data.id))
    .returning();
  if (deleted.length === 0) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.status(204).end();
});

router.post("/:id/generate", async (req, res) => {
  const paramsParsed = GenerateProjectCodeParams.safeParse({ id: Number(req.params.id) });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const bodyParsed = GenerateProjectCodeBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }

  const project = await db.query.phpProjects.findFirst({
    where: eq(phpProjects.id, paramsParsed.data.id),
  });
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  await createCheckpoint(paramsParsed.data.id, `Before generation`, "pre-generate");

  await db
    .update(phpProjects)
    .set({ status: "generating", updatedAt: new Date() })
    .where(eq(phpProjects.id, paramsParsed.data.id));

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    const userPrompt = `Project Name: ${project.name}
Project Description: ${project.description}

Additional requirements: ${bodyParsed.data.prompt}

Generate a complete PHP project for this. Include all necessary files.`;

    const stream = await openai.chat.completions.create({
      model: "gpt-5.4",
      max_completion_tokens: 32000,
      messages: [
        { role: "system", content: PHP_SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
      stream: true,
    });

    let fullContent = "";
    for await (const chunk of stream) {
      const content = chunk.choices[0]?.delta?.content;
      if (content) {
        fullContent += content;
        res.write(`data: ${JSON.stringify({ type: "chunk", content })}\n\n`);
      }
    }

    let filesData: Array<{ path: string; content: string; language?: string }> = [];
    try {
      const jsonMatch = fullContent.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        filesData = JSON.parse(jsonMatch[0]);
      }
    } catch {
      await db
        .update(phpProjects)
        .set({ status: "error", updatedAt: new Date() })
        .where(eq(phpProjects.id, paramsParsed.data.id));
      res.write(`data: ${JSON.stringify({ type: "error", message: "Failed to parse generated code" })}\n\n`);
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
      return;
    }

    await db.delete(phpFiles).where(eq(phpFiles.projectId, paramsParsed.data.id));

    for (const file of filesData) {
      const language = file.language ?? detectLanguage(file.path);
      const [inserted] = await db
        .insert(phpFiles)
        .values({ projectId: paramsParsed.data.id, path: file.path, content: file.content, language })
        .returning();
      res.write(
        `data: ${JSON.stringify({
          type: "file",
          path: file.path,
          content: file.content,
          language,
          id: inserted.id,
        })}\n\n`
      );
    }

    await db
      .update(phpProjects)
      .set({ status: "completed", fileCount: filesData.length, updatedAt: new Date() })
      .where(eq(phpProjects.id, paramsParsed.data.id));

    await createCheckpoint(paramsParsed.data.id, `Generated: ${filesData.length} files`, "generate");

    res.write(`data: ${JSON.stringify({ done: true, fileCount: filesData.length })}\n\n`);
    res.end();
  } catch (err) {
    await db
      .update(phpProjects)
      .set({ status: "error", updatedAt: new Date() })
      .where(eq(phpProjects.id, paramsParsed.data.id));
    res.write(`data: ${JSON.stringify({ type: "error", message: "Generation failed" })}\n\n`);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  }
});

router.get("/:id/download", async (req, res) => {
  const archiver = (await import("archiver")).default;
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [project] = await db.select().from(phpProjects).where(eq(phpProjects.id, projectId));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const files = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  if (files.length === 0) {
    res.status(400).json({ error: "Project has no files" });
    return;
  }
  const safeName = project.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "project";

  // Defense-in-depth: sanitize each entry path to prevent ZIP-Slip when extracted
  const MAX_BYTES = 50 * 1024 * 1024; // 50MB cap
  const MAX_ENTRIES = 500;
  function safeEntryName(p: string): string | null {
    if (!p) return null;
    const normalized = p.replace(/\\/g, "/").replace(/^\/+/, "");
    if (
      normalized.length === 0 ||
      normalized.length > 512 ||
      normalized.split("/").some((seg) => seg === ".." || seg === "" || seg === ".")
    ) {
      return null;
    }
    return normalized;
  }

  let totalBytes = 0;
  const entries: { name: string; content: string }[] = [];
  for (const f of files) {
    const safe = safeEntryName(f.path);
    if (!safe) continue;
    totalBytes += Buffer.byteLength(f.content, "utf-8");
    if (totalBytes > MAX_BYTES || entries.length >= MAX_ENTRIES) {
      res.status(413).json({ error: "Project too large to download" });
      return;
    }
    entries.push({ name: `${safeName}/${safe}`, content: f.content });
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}.zip"`);
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("error", (err: Error) => {
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    } else {
      res.destroy(err);
    }
  });
  res.on("close", () => { try { archive.abort(); } catch { /* noop */ } });
  archive.pipe(res);
  for (const e of entries) archive.append(e.content, { name: e.name });
  await archive.finalize();
});

router.get("/:id/files", async (req, res) => {
  const parsed = ListProjectFilesParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const files = await db
    .select()
    .from(phpFiles)
    .where(eq(phpFiles.projectId, parsed.data.id))
    .orderBy(phpFiles.path);
  res.json(
    files.map((f) => ({
      id: f.id,
      projectId: f.projectId,
      path: f.path,
      content: f.content,
      language: f.language,
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
    }))
  );
});

router.put("/:id/files/:fileId", async (req, res) => {
  const paramsParsed = UpdateProjectFileParams.safeParse({
    id: Number(req.params.id),
    fileId: Number(req.params.fileId),
  });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const bodyParsed = UpdateProjectFileBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const [existingFile] = await db.select().from(phpFiles).where(eq(phpFiles.id, paramsParsed.data.fileId));
  if (!existingFile || existingFile.projectId !== paramsParsed.data.id) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  // Optimistic-concurrency check: client may pass `ifUnchangedSince` (the
  // updatedAt they last loaded). If the server-side row has moved on (e.g. AI
  // auto-applied changes while the user was editing), refuse the write so the
  // editor can prompt instead of silently overwriting.
  const ifUnchangedSince = req.body?.ifUnchangedSince;
  if (typeof ifUnchangedSince === "string") {
    const clientStamp = new Date(ifUnchangedSince).getTime();
    const serverStamp = existingFile.updatedAt.getTime();
    if (Number.isFinite(clientStamp) && serverStamp > clientStamp) {
      res.status(409).json({
        error: "File was modified since you opened it",
        currentContent: existingFile.content,
        currentUpdatedAt: existingFile.updatedAt.toISOString(),
      });
      return;
    }
  }
  if (existingFile.content !== bodyParsed.data.content) {
    await createCheckpoint(existingFile.projectId, `Edit ${existingFile.path}`, "edit");
  }
  const [updated] = await db
    .update(phpFiles)
    .set({ content: bodyParsed.data.content, updatedAt: new Date() })
    .where(eq(phpFiles.id, paramsParsed.data.fileId))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  await syncFileToPreview(updated.projectId, updated.path, updated.content);
  res.json({
    id: updated.id,
    projectId: updated.projectId,
    path: updated.path,
    content: updated.content,
    language: updated.language,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  });
});

// ============================================================
// File CRUD: create, delete, rename
// ============================================================

function isSafePath(p: unknown): p is string {
  if (typeof p !== "string") return false;
  if (p.length === 0 || p.length > 512) return false;
  // Reject backslashes, leading slashes (absolute paths), and any non-allowlisted chars.
  if (p.includes("\\")) return false;
  if (p.startsWith("/")) return false;
  if (!/^[a-zA-Z0-9._\-/]+$/.test(p)) return false;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return false;
  return true;
}

router.post("/:id/files", async (req, res) => {
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const { path, content } = req.body ?? {};
  if (!isSafePath(path)) {
    res.status(400).json({ error: "Invalid file path" });
    return;
  }
  if (typeof content !== "string") {
    res.status(400).json({ error: "Content must be a string" });
    return;
  }
  const [project] = await db.select().from(phpProjects).where(eq(phpProjects.id, projectId));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const existing = await db
    .select()
    .from(phpFiles)
    .where(eq(phpFiles.projectId, projectId));
  if (existing.some((f) => f.path === path)) {
    res.status(409).json({ error: "A file with that path already exists" });
    return;
  }
  const language = detectLanguage(path);
  await createCheckpoint(projectId, `Create ${path}`, "create");
  const [created] = await db
    .insert(phpFiles)
    .values({ projectId, path, content, language })
    .returning();
  await db
    .update(phpProjects)
    .set({ fileCount: existing.length + 1, updatedAt: new Date() })
    .where(eq(phpProjects.id, projectId));
  await syncFileToPreview(projectId, created.path, created.content);
  res.status(201).json({
    id: created.id,
    projectId: created.projectId,
    path: created.path,
    content: created.content,
    language: created.language,
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
  });
});

router.delete("/:id/files/:fileId", async (req, res) => {
  const projectId = Number(req.params.id);
  const fileId = Number(req.params.fileId);
  if (!Number.isFinite(projectId) || !Number.isFinite(fileId)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [file] = await db.select().from(phpFiles).where(eq(phpFiles.id, fileId));
  if (!file || file.projectId !== projectId) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  await createCheckpoint(projectId, `Delete ${file.path}`, "delete");
  await db.delete(phpFiles).where(eq(phpFiles.id, fileId));
  await removeFileFromPreview(projectId, file.path);
  const remaining = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  await db
    .update(phpProjects)
    .set({ fileCount: remaining.length, updatedAt: new Date() })
    .where(eq(phpProjects.id, projectId));
  res.status(204).end();
});

router.patch("/:id/files/:fileId", async (req, res) => {
  const projectId = Number(req.params.id);
  const fileId = Number(req.params.fileId);
  if (!Number.isFinite(projectId) || !Number.isFinite(fileId)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const { path } = req.body ?? {};
  if (!isSafePath(path)) {
    res.status(400).json({ error: "Invalid new path" });
    return;
  }
  const [file] = await db.select().from(phpFiles).where(eq(phpFiles.id, fileId));
  if (!file || file.projectId !== projectId) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  const others = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  if (others.some((f) => f.id !== fileId && f.path === path)) {
    res.status(409).json({ error: "Another file with that path already exists" });
    return;
  }
  const language = detectLanguage(path);
  await createCheckpoint(projectId, `Rename ${file.path} → ${path}`, "rename");
  const [updated] = await db
    .update(phpFiles)
    .set({ path, language, updatedAt: new Date() })
    .where(eq(phpFiles.id, fileId))
    .returning();
  await removeFileFromPreview(projectId, file.path);
  await syncFileToPreview(projectId, updated.path, updated.content);
  res.json({
    id: updated.id,
    projectId: updated.projectId,
    path: updated.path,
    content: updated.content,
    language: updated.language,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  });
});

// ============================================================
// Database config: get & set
// ============================================================

router.get("/:id/database", async (req, res) => {
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [project] = await db.select().from(phpProjects).where(eq(phpProjects.id, projectId));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const cfg = project.databaseConfig;
  res.json({
    config: cfg
      ? { ...cfg, pass: cfg.pass ? "********" : "" }
      : { driver: "sqlite" },
  });
});

router.put("/:id/database", async (req, res) => {
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const { driver, host, port, name, user, pass } = req.body ?? {};
  if (!["sqlite", "mysql", "pgsql"].includes(driver)) {
    res.status(400).json({ error: "driver must be sqlite | mysql | pgsql" });
    return;
  }
  const [project] = await db.select().from(phpProjects).where(eq(phpProjects.id, projectId));
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  let cfg: any;
  if (driver === "sqlite") {
    cfg = { driver: "sqlite" };
  } else {
    if (typeof host !== "string" || !host.trim()) {
      res.status(400).json({ error: "host is required for mysql/pgsql" });
      return;
    }
    if (typeof name !== "string" || !name.trim()) {
      res.status(400).json({ error: "database name is required" });
      return;
    }
    // Preserve existing password if client sent the masked placeholder.
    // Otherwise encrypt the new password before persisting (B3).
    const existing = project.databaseConfig;
    const incomingPass = typeof pass === "string" ? pass : "";
    const finalPass =
      incomingPass === "********" && existing?.pass
        ? existing.pass // already-encrypted blob, leave as-is
        : encryptSecret(incomingPass);
    cfg = {
      driver,
      host: host.trim(),
      port: Number(port) || (driver === "mysql" ? 3306 : 5432),
      name: name.trim(),
      user: typeof user === "string" ? user : "",
      pass: finalPass,
    };
  }
  await db
    .update(phpProjects)
    .set({ databaseConfig: cfg, updatedAt: new Date() })
    .where(eq(phpProjects.id, projectId));
  res.json({
    config: { ...cfg, pass: cfg.pass ? "********" : "" },
  });
});

// ============================================================
// Checkpoints: list, get, restore, delete, manual create
// ============================================================

router.get("/:id/checkpoints", async (req, res) => {
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  // Pagination: ?limit=50&before=<id> — returns up to `limit` newest checkpoints
  // older than `before`. Default limit 50 (matches MAX_CHECKPOINTS_PER_PROJECT).
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const beforeRaw = req.query.before;
  const before = Number(beforeRaw);
  const where = Number.isFinite(before) && before > 0
    ? and(eq(phpCheckpoints.projectId, projectId), lt(phpCheckpoints.id, before))
    : eq(phpCheckpoints.projectId, projectId);
  const rows = await db
    .select({
      id: phpCheckpoints.id,
      projectId: phpCheckpoints.projectId,
      label: phpCheckpoints.label,
      trigger: phpCheckpoints.trigger,
      fileCount: phpCheckpoints.fileCount,
      createdAt: phpCheckpoints.createdAt,
    })
    .from(phpCheckpoints)
    .where(where)
    .orderBy(desc(phpCheckpoints.id))
    .limit(limit);
  res.json(
    rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      label: r.label,
      trigger: r.trigger,
      fileCount: r.fileCount,
      createdAt: r.createdAt.toISOString(),
    }))
  );
});

router.post("/:id/checkpoints", async (req, res) => {
  const projectId = Number(req.params.id);
  if (!Number.isFinite(projectId)) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const label = typeof req.body?.label === "string" && req.body.label.trim()
    ? req.body.label.trim().slice(0, 200)
    : "Manual checkpoint";
  await createCheckpoint(projectId, label, "manual");
  res.status(201).json({ ok: true });
});

router.post("/:id/checkpoints/:cid/restore", async (req, res) => {
  const projectId = Number(req.params.id);
  const cid = Number(req.params.cid);
  if (!Number.isFinite(projectId) || !Number.isFinite(cid)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [cp] = await db.select().from(phpCheckpoints).where(eq(phpCheckpoints.id, cid));
  if (!cp || cp.projectId !== projectId) {
    res.status(404).json({ error: "Checkpoint not found" });
    return;
  }

  // Defense in depth: validate every restored path before touching the DB.
  for (const f of cp.files) {
    if (!isSafePath(f.path)) {
      res.status(400).json({ error: `Checkpoint contains unsafe file path: ${String(f.path)}` });
      return;
    }
  }

  // Snapshot current state first so the restore itself is reversible.
  await createCheckpoint(projectId, `Before restore of #${cid}`, "pre-restore");

  // Capture current preview files so we can remove them after the DB swap.
  const currentFiles = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));

  // Atomic DB swap: delete + insert + project update inside a single transaction.
  await db.transaction(async (tx) => {
    await tx.delete(phpFiles).where(eq(phpFiles.projectId, projectId));
    if (cp.files.length > 0) {
      await tx.insert(phpFiles).values(
        cp.files.map((f) => ({
          projectId,
          path: f.path,
          content: f.content,
          language: f.language,
        }))
      );
    }
    await tx
      .update(phpProjects)
      .set({ fileCount: cp.files.length, updatedAt: new Date() })
      .where(eq(phpProjects.id, projectId));
  });

  // Best-effort preview sync after the DB is consistent.
  for (const f of currentFiles) {
    try { await removeFileFromPreview(projectId, f.path); } catch { /* ignore */ }
  }
  for (const f of cp.files) {
    try { await syncFileToPreview(projectId, f.path, f.content); } catch { /* ignore */ }
  }

  res.json({ ok: true, restoredFiles: cp.files.length });
});

// Diff a checkpoint against the project's current state. Used by the UI to
// show "what would change if I restored this checkpoint?".
router.get("/:id/checkpoints/:cid/diff", async (req, res) => {
  const projectId = Number(req.params.id);
  const cid = Number(req.params.cid);
  if (!Number.isFinite(projectId) || !Number.isFinite(cid)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [cp] = await db.select().from(phpCheckpoints).where(eq(phpCheckpoints.id, cid));
  if (!cp || cp.projectId !== projectId) {
    res.status(404).json({ error: "Checkpoint not found" });
    return;
  }
  const current = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  const currentMap = new Map(current.map((f) => [f.path, f.content]));
  const checkpointMap = new Map(cp.files.map((f) => [f.path, f.content]));

  const added: string[] = []; // present in checkpoint, missing now → restore would re-create
  const removed: string[] = []; // present now, missing in checkpoint → restore would delete
  const modified: Array<{ path: string; currentContent: string; checkpointContent: string }> = [];
  const unchanged: string[] = [];

  for (const [path, content] of checkpointMap) {
    if (!currentMap.has(path)) {
      added.push(path);
    } else if (currentMap.get(path) !== content) {
      modified.push({
        path,
        currentContent: currentMap.get(path) || "",
        checkpointContent: content,
      });
    } else {
      unchanged.push(path);
    }
  }
  for (const path of currentMap.keys()) {
    if (!checkpointMap.has(path)) removed.push(path);
  }
  added.sort();
  removed.sort();
  modified.sort((a, b) => a.path.localeCompare(b.path));
  res.json({ added, removed, modified, unchangedCount: unchanged.length });
});

// Undo the file changes from a single AI assistant turn by restoring the
// "Before AI edit" checkpoint that was taken just before that message.
router.post("/:id/messages/:messageId/undo", async (req, res) => {
  const projectId = Number(req.params.id);
  const messageId = Number(req.params.messageId);
  if (!Number.isFinite(projectId) || !Number.isFinite(messageId)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg) {
    res.status(404).json({ error: "Message not found" });
    return;
  }
  if (msg.role !== "assistant") {
    res.status(400).json({ error: "Can only undo assistant turns" });
    return;
  }
  const applied = (msg.appliedFiles ?? []) as Array<{ path: string; action: string }>;
  if (applied.length === 0) {
    res.status(400).json({ error: "This turn did not modify any files" });
    return;
  }
  // Find the most recent pre-ai-edit checkpoint created before this message.
  const candidates = await db
    .select()
    .from(phpCheckpoints)
    .where(
      and(
        eq(phpCheckpoints.projectId, projectId),
        eq(phpCheckpoints.trigger, "pre-ai-edit"),
        lt(phpCheckpoints.createdAt, msg.createdAt),
      ),
    )
    .orderBy(desc(phpCheckpoints.createdAt))
    .limit(1);
  const cp = candidates[0];
  if (!cp) {
    res.status(404).json({ error: "No pre-AI-edit checkpoint found for this turn" });
    return;
  }
  for (const f of cp.files) {
    if (!isSafePath(f.path)) {
      res.status(400).json({ error: `Unsafe path in checkpoint: ${String(f.path)}` });
      return;
    }
  }

  // Snapshot current state first so the undo itself can be undone.
  await createCheckpoint(projectId, `Before undo of AI turn`, "pre-restore");

  const currentFiles = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  await db.transaction(async (tx) => {
    await tx.delete(phpFiles).where(eq(phpFiles.projectId, projectId));
    if (cp.files.length > 0) {
      await tx.insert(phpFiles).values(
        cp.files.map((f) => ({
          projectId,
          path: f.path,
          content: f.content,
          language: f.language,
        })),
      );
    }
    await tx
      .update(phpProjects)
      .set({ fileCount: cp.files.length, updatedAt: new Date() })
      .where(eq(phpProjects.id, projectId));
  });
  for (const f of currentFiles) {
    try { await removeFileFromPreview(projectId, f.path); } catch { /* ignore */ }
  }
  for (const f of cp.files) {
    try { await syncFileToPreview(projectId, f.path, f.content); } catch { /* ignore */ }
  }
  res.json({ ok: true, restoredFiles: cp.files.length, undidPaths: applied.map((a) => a.path) });
});

router.delete("/:id/checkpoints/:cid", async (req, res) => {
  const projectId = Number(req.params.id);
  const cid = Number(req.params.cid);
  if (!Number.isFinite(projectId) || !Number.isFinite(cid)) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [cp] = await db.select().from(phpCheckpoints).where(eq(phpCheckpoints.id, cid));
  if (!cp || cp.projectId !== projectId) {
    res.status(404).json({ error: "Checkpoint not found" });
    return;
  }
  await db.delete(phpCheckpoints).where(eq(phpCheckpoints.id, cid));
  res.status(204).end();
});

export default router;
