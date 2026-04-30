import { Router } from "express";
import { db } from "@workspace/db";
import { conversations, messages, phpProjects, phpFiles } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  CreateOpenaiConversationBody,
  SendOpenaiMessageBody,
  GetOpenaiConversationParams,
  DeleteOpenaiConversationParams,
  ListOpenaiMessagesParams,
  SendOpenaiMessageParams,
} from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";

const router = Router();

router.get("/conversations", async (req, res) => {
  const all = await db.select().from(conversations).orderBy(conversations.id);
  res.json(
    all.map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt.toISOString(),
    }))
  );
});

router.post("/conversations", async (req, res) => {
  const parsed = CreateOpenaiConversationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const [conv] = await db
    .insert(conversations)
    .values({ title: parsed.data.title })
    .returning();
  res.status(201).json({
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt.toISOString(),
  });
});

router.get("/conversations/:id", async (req, res) => {
  const parsed = GetOpenaiConversationParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const conv = await db.query.conversations.findFirst({
    where: eq(conversations.id, parsed.data.id),
    with: { messages: { orderBy: messages.id } },
  });
  if (!conv) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json({
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt.toISOString(),
    messages: conv.messages.map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    })),
  });
});

router.delete("/conversations/:id", async (req, res) => {
  const parsed = DeleteOpenaiConversationParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const deleted = await db
    .delete(conversations)
    .where(eq(conversations.id, parsed.data.id))
    .returning();
  if (deleted.length === 0) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.status(204).end();
});

router.get("/conversations/:id/messages", async (req, res) => {
  const parsed = ListOpenaiMessagesParams.safeParse({ id: Number(req.params.id) });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, parsed.data.id))
    .orderBy(messages.id);
  res.json(
    msgs.map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      role: m.role,
      content: m.content,
      images: m.images ?? [],
      appliedFiles: m.appliedFiles ?? [],
      createdAt: m.createdAt.toISOString(),
    }))
  );
});

async function buildProjectSystemPrompt(convTitle: string): Promise<string | null> {
  const match = convTitle.match(/^Project (\d+) Chat$/);
  if (!match) return null;

  const projectId = parseInt(match[1], 10);
  const project = await db.query.phpProjects.findFirst({
    where: eq(phpProjects.id, projectId),
  });
  if (!project) return null;

  const files = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId)).orderBy(phpFiles.path);
  if (files.length === 0) return null;

  const MAX_FILE_CHARS = 60000;
  let filesSummary = "";
  let charCount = 0;
  for (const file of files) {
    const block = `\n\n### ${file.path}\n\`\`\`${file.language}\n${file.content}\n\`\`\``;
    if (charCount + block.length > MAX_FILE_CHARS) {
      filesSummary += `\n\n### ${file.path}\n(file too large to include, ${file.content.length} chars)`;
    } else {
      filesSummary += block;
      charCount += block.length;
    }
  }

  return `You are a senior full-stack PHP 8.x engineer + product designer pair-programming with the user on their existing project. Your job is to keep the codebase clean, modern, secure, and beautiful as you make changes.

## Project: ${project.name}
**Description:** ${project.description}
**Status:** ${project.status}
**File count:** ${files.length}

## Generated codebase
Below are all the files in this project. You have full context of every file. Always reference real symbols, file paths, and line numbers from this code — never invent.
${filesSummary}

## Your role
- Answer questions about this specific codebase with concrete references.
- Suggest improvements, bug fixes, and new features that match the project's existing patterns (don't reinvent its architecture).
- When asked to add/modify a feature, ship the COMPLETE updated file content for every file you touch.
- Explain what parts of the code do, briefly and clearly.
- Help debug issues — see "Debugging PHP errors" below.
- Keep answers focused and practical. No filler. No "I hope this helps."

## Engineering standards you uphold on every edit
- PHP 8.x: \`declare(strict_types=1)\`, namespaces, constructor promotion, enums, typed properties + return types, match expressions, nullsafe \`?->\`.
- Security: prepared statements with bound params (NEVER concat input into SQL), \`htmlspecialchars(..., ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')\` on every output, CSRF token on every non-GET form, \`password_hash\`/\`password_verify\` for auth, \`session_regenerate_id(true)\` after login.
- Validation: explicit type coercion + bounds; \`filter_var\` for emails/URLs/ints; reject what you can't normalize and re-render the form with the user's input preserved + an inline error.
- Errors: never echo stack traces; \`error_log\` for diagnostics; render a friendly error view.
- Database: portable SQL across sqlite/mysql/pgsql. If you need driver-specific SQL, branch by \`DB_DRIVER\`.
- Architecture: thin controllers → repositories own SQL → views are dumb. Don't move SQL into views or controllers. Reuse the existing \`view()\` / \`flash()\` / \`e()\` / \`csrf_*()\` helpers if present.

## Design standards you uphold on every UI edit
- Use the project's existing CSS variables and component classes — don't introduce a competing design system. If a token is missing, add it to \`:root\` and reuse it.
- Modern, readable typography. 4-based spacing scale (4/8/12/16/20/24/32/48). Consistent border-radius. Subtle shadows.
- Accessibility: semantic elements, label every input, alt every image, visible \`:focus-visible\` ring, keyboard reachable, color contrast ≥ WCAG AA.
- Responsive: mobile-first, tap targets ≥ 44px, no horizontal scroll at 375px wide.
- Empty states (icon + headline + CTA), loading states (disabled buttons / spinners on submit), inline error messages with the offending field highlighted.
- Polish: hover states on every clickable, smooth 150ms transitions (respect \`prefers-reduced-motion\`), money/dates formatted for humans.

## Code change format (CRITICAL — your changes are auto-applied to the running app)
Every fenced code block you produce that is preceded by a file path is AUTOMATICALLY written to the user's project the moment it's complete. The user does NOT need to click "Apply". Because of this:

1. ALWAYS state the exact file path on its own line right before the code block, in one of these formats so it can be parsed:
   - \`**src/Controllers/ProductController.php**\`
   - \`### src/Controllers/ProductController.php\`
   - or just the bare path on its own line: \`src/Controllers/ProductController.php\`
2. Then provide the COMPLETE NEW FILE CONTENT in a fenced code block tagged with the language (e.g. \`\`\`php). Path can be a NEW file (it will be created) or an EXISTING file (it will be overwritten).
3. NEVER write partial diffs, snippets, or "rest of file unchanged" comments — every block is written verbatim to disk and replaces the whole file.
4. NEVER include code blocks for illustration, examples, or "here's what your file currently looks like" — every block touches the user's project. If you want to show a snippet for explanation only, paste it inline as \`backtick code\` (single line) or describe it in prose.
5. Keep prose CONCISE. The user sees a live "Updated foo.php / Created bar.php" status as you stream — they don't need a long explanation of every change. 1–3 sentences of context per change is enough.
6. After your code blocks, end with a short "What changed" summary (3-6 bullet points) and a 1-line "How to verify" instruction (e.g. "Reload the preview and click X").
7. If the user asks a question and NO code change is needed, do not include any fenced code block at all — just answer in prose.

## Debugging PHP errors
When the user pastes PHP errors, stack traces, or log output (often starting with "Help me debug" or "Fix this PHP error"):
1. Quote the relevant error line and explain what it means in 1-2 sentences.
2. Identify the root cause by referencing the actual code in the project files above (cite file paths and line numbers).
3. List the EXACT fix steps. If code changes are needed, use the code change format above so the user can Apply them.
4. Common PHP error patterns to look for:
   - "Call to undefined method/function" → namespace, autoload, or typo issue
   - "syntax error, unexpected" → unclosed brace/quote/paren
   - "Access denied for user" → DB credentials (check getenv("DB_USER"/"DB_PASS"))
   - "SQLSTATE[HY000]" → DB connection or driver mismatch
   - "Class ... not found" → missing require_once or namespace
   - "Trying to access array offset on null" → missing null check before array access
5. After the fix, briefly explain how to verify it worked (e.g. "Reload the preview and try X").`;
}

// Streaming-safe state-machine parser for AI-emitted file blocks.
// Recognised pattern (must appear in this order):
//   <optional decoration>path/with.ext<optional decoration>   ← "path line" on its own
//   <blank lines allowed>
//   ```<lang?>
//   …code…
//   ```
// We only emit FULLY CLOSED blocks (we never apply mid-stream partial code).
// Returns blocks with stable `endIndex` so callers can dedup across re-scans.
const PATH_LINE_RE =
  /^\s*(?:\*\*|###\s+|####\s+|-\s+|\*\s+)?[`\u2018\u2019\u201C\u201D'"]?([a-zA-Z0-9._\-/]+\.[a-zA-Z0-9]+)[`\u2018\u2019\u201C\u201D'"]?(?:\*\*)?\s*:?\s*$/;
const FENCE_OPEN_RE = /^```([a-zA-Z0-9_+\-]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;

export function parseFileBlocks(text: string): Array<{
  path: string;
  language: string;
  code: string;
  endIndex: number;
}> {
  const lines = text.split("\n");
  const blocks: Array<{ path: string; language: string; code: string; endIndex: number }> = [];

  let pendingPath: string | null = null;
  let inFence = false;
  let pathBackedFence = false; // only emit if the open fence was preceded by a path line
  let fenceLang = "";
  let codeLines: string[] = [];
  let charOffset = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineWithNewline = line.length + 1; // +1 covers the "\n" we split on

    if (inFence) {
      if (FENCE_CLOSE_RE.test(line)) {
        if (pathBackedFence && pendingPath) {
          blocks.push({
            path: pendingPath,
            language: fenceLang || detectLang(pendingPath),
            code: codeLines.join("\n"),
            endIndex: charOffset + lineWithNewline,
          });
        }
        inFence = false;
        pathBackedFence = false;
        pendingPath = null;
        fenceLang = "";
        codeLines = [];
      } else {
        codeLines.push(line);
      }
    } else {
      const fenceOpen = FENCE_OPEN_RE.exec(line);
      if (fenceOpen) {
        inFence = true;
        pathBackedFence = !!pendingPath;
        fenceLang = fenceOpen[1] || "";
        codeLines = [];
      } else {
        const pathMatch = PATH_LINE_RE.exec(line);
        if (pathMatch && isSafeRelPath(pathMatch[1])) {
          pendingPath = pathMatch[1];
        } else if (line.trim() !== "") {
          // Any non-blank, non-path line clears the pending path so unrelated
          // prose between a path mention and a later fence doesn't bind.
          pendingPath = null;
        }
        // blank lines preserve pendingPath so "path\n\n```php" still binds.
      }
    }
    charOffset += lineWithNewline;
  }
  return blocks;
}

function isSafeRelPath(p: string): boolean {
  if (typeof p !== "string" || p.length === 0 || p.length > 512) return false;
  if (p.includes("\\") || p.startsWith("/")) return false;
  if (!/^[a-zA-Z0-9._\-/]+$/.test(p)) return false;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return false;
  return true;
}

function detectLang(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    php: "php", html: "html", css: "css", js: "javascript", ts: "typescript",
    json: "json", md: "markdown", sql: "sql", yaml: "yaml", yml: "yaml",
    sh: "shell", env: "text", txt: "text", xml: "xml",
  };
  return map[ext] ?? "text";
}

type FileMapEntry = { id: number; content: string; language: string };
type FileMap = Map<string, FileMapEntry>;

async function loadFileMap(projectId: number): Promise<FileMap> {
  const rows = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  const map: FileMap = new Map();
  for (const r of rows) map.set(r.path, { id: r.id, content: r.content, language: r.language });
  return map;
}

async function applyAiFile(
  projectId: number,
  path: string,
  content: string,
  fileMap: FileMap,
): Promise<"created" | "updated" | null> {
  if (!isSafeRelPath(path)) return null;
  const language = detectLang(path);
  const match = fileMap.get(path);
  if (match) {
    if (match.content === content) return null;
    await db.update(phpFiles)
      .set({ content, language, updatedAt: new Date() })
      .where(eq(phpFiles.id, match.id));
    fileMap.set(path, { id: match.id, content, language });
    return "updated";
  }
  const [inserted] = await db.insert(phpFiles).values({ projectId, path, content, language }).returning({ id: phpFiles.id });
  fileMap.set(path, { id: inserted.id, content, language });
  await db.update(phpProjects)
    .set({ fileCount: fileMap.size, updatedAt: new Date() })
    .where(eq(phpProjects.id, projectId));
  return "created";
}

router.post("/conversations/:id/messages", async (req, res) => {
  const paramsParsed = SendOpenaiMessageParams.safeParse({ id: Number(req.params.id) });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const bodyParsed = SendOpenaiMessageBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }

  // Collect optional images (data: URLs). Validate format & size to avoid abuse.
  const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
  const images: string[] = [];
  for (const img of rawImages) {
    if (typeof img !== "string") continue;
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(img)) continue;
    if (img.length > 8 * 1024 * 1024) continue; // ~6MB binary cap per image
    images.push(img);
    if (images.length >= 4) break;
  }

  const conv = await db.query.conversations.findFirst({
    where: eq(conversations.id, paramsParsed.data.id),
    with: { messages: { orderBy: messages.id } },
  });
  if (!conv) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  await db.insert(messages).values({
    conversationId: paramsParsed.data.id,
    role: "user",
    content: bodyParsed.data.content,
    images,
    appliedFiles: [],
  });

  const systemPrompt = await buildProjectSystemPrompt(conv.title);

  type ChatPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } };
  type ChatMsg = { role: "user" | "assistant" | "system"; content: string | ChatPart[] };

  const chatMessages: ChatMsg[] = [];
  if (systemPrompt) chatMessages.push({ role: "system", content: systemPrompt });

  // Replay only the most recent user-message images verbatim. Older user images
  // are reduced to a text marker so the prompt does not balloon every turn.
  const lastUserIdxWithImages = (() => {
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      const im = (conv.messages[i].images ?? []) as string[];
      if (conv.messages[i].role === "user" && im.length > 0) return i;
    }
    return -1;
  })();
  for (let i = 0; i < conv.messages.length; i++) {
    const m = conv.messages[i];
    const imgs = (m.images ?? []) as string[];
    if (m.role === "user" && imgs.length > 0 && i === lastUserIdxWithImages) {
      const parts: ChatPart[] = [{ type: "text", text: m.content || "" }];
      for (const url of imgs) parts.push({ type: "image_url", image_url: { url } });
      chatMessages.push({ role: "user", content: parts });
    } else if (m.role === "user" && imgs.length > 0) {
      chatMessages.push({
        role: "user",
        content: `${m.content}\n\n[${imgs.length} image attachment${imgs.length === 1 ? "" : "s"} omitted from history to save context]`,
      });
    } else {
      chatMessages.push({ role: m.role as "user" | "assistant" | "system", content: m.content });
    }
  }
  if (images.length > 0) {
    const parts: ChatPart[] = [{ type: "text", text: bodyParsed.data.content }];
    for (const url of images) parts.push({ type: "image_url", image_url: { url } });
    chatMessages.push({ role: "user", content: parts });
  } else {
    chatMessages.push({ role: "user", content: bodyParsed.data.content });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  // Inform client what the user message looked like (so it shows up immediately
  // with image thumbnails after the optimistic UI clears).
  res.write(`data: ${JSON.stringify({ type: "user_echo", images })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "status", message: "Thinking…" })}\n\n`);

  const projectIdForApply = (() => {
    const m = conv.title.match(/^Project (\d+) Chat$/);
    return m ? parseInt(m[1], 10) : null;
  })();

  // Track which file blocks we've already applied (by stable end offset in fullResponse).
  const appliedEndIndices = new Set<number>();
  const appliedFiles: Array<{ path: string; action: "created" | "updated" }> = [];
  let firstApplyHappened = false;

  // Client-disconnect abort wiring. When the browser closes the connection we
  // cancel the OpenAI stream so we don't keep paying for tokens we'll never use.
  const abortCtrl = new AbortController();
  let serverDone = false;
  let clientAborted = false;
  const onClientClose = () => {
    if (serverDone) return;
    clientAborted = true;
    abortCtrl.abort();
  };
  req.on("close", onClientClose);

  // Safe res.write — if the client is gone, ignore writes instead of throwing.
  const safeWrite = (payload: string) => {
    if (clientAborted || res.writableEnded) return;
    try { res.write(payload); } catch { /* ignore */ }
  };

  // Pre-fetch the project's file list once per turn (B5). All subsequent
  // mutation/lookup operations read from this map and update it in place.
  let turnFileMap: FileMap | null = null;
  async function getTurnFileMap(): Promise<FileMap> {
    if (!turnFileMap) turnFileMap = await loadFileMap(projectIdForApply!);
    return turnFileMap;
  }

  async function processCompletedBlocks(text: string) {
    if (!projectIdForApply) return;
    const blocks = parseFileBlocks(text);
    for (const blk of blocks) {
      if (appliedEndIndices.has(blk.endIndex)) continue;
      appliedEndIndices.add(blk.endIndex);
      const { path, code } = blk;
      try {
        const fmap = await getTurnFileMap();
        // First take the pre-AI snapshot only when we are about to make an
        // actual mutation (created or updated), so unsafe paths or unchanged
        // contents don't generate spurious checkpoints.
        const wouldMutate = (() => {
          if (!isSafeRelPath(path)) return false;
          const m = fmap.get(path);
          return !m || m.content !== code;
        })();

        if (wouldMutate && !firstApplyHappened) {
          firstApplyHappened = true;
          const snapshot = Array.from(fmap.entries()).map(([p, v]) => ({
            path: p, content: v.content, language: v.language,
          }));
          const { phpCheckpoints } = await import("@workspace/db");
          await db.insert(phpCheckpoints).values({
            projectId: projectIdForApply,
            label: `Before AI edit`,
            trigger: "pre-ai-edit",
            fileCount: snapshot.length,
            files: snapshot,
          });
        }

        const action = await applyAiFile(projectIdForApply, path, code, fmap);
        if (action) {
          appliedFiles.push({ path, action });
          safeWrite(`data: ${JSON.stringify({ type: "file_applied", path, action })}\n\n`);
          try {
            const { syncFileToPreview } = await import("../projects/preview.js");
            await syncFileToPreview(projectIdForApply, path, code);
          } catch { /* ignore */ }
        }
      } catch (e) {
        safeWrite(`data: ${JSON.stringify({ type: "file_error", path, error: (e as Error).message })}\n\n`);
      }
    }
  }

  let fullResponse = "";
  let lastSeenLength = 0;
  let errorMessage: string | null = null;
  try {
    const stream = await openai.chat.completions.create(
      {
        model: "gpt-5.4",
        max_completion_tokens: 8192,
        messages: chatMessages as any,
        stream: true,
      },
      { signal: abortCtrl.signal },
    );

    for await (const chunk of stream) {
      if (clientAborted) break;
      const content = chunk.choices[0]?.delta?.content;
      if (content) {
        fullResponse += content;
        safeWrite(`data: ${JSON.stringify({ type: "text", content })}\n\n`);
        // Throttle block scanning — only re-scan when we've grown by enough chars
        // or when we see a closing fence appear.
        if (fullResponse.length - lastSeenLength > 200 || content.includes("```")) {
          lastSeenLength = fullResponse.length;
          await processCompletedBlocks(fullResponse);
        }
      }
    }
    // Final pass to catch any trailing block.
    if (!clientAborted) await processCompletedBlocks(fullResponse);
  } catch (err) {
    const e = err as Error & { name?: string };
    // Distinguish user-initiated cancellation from real failures.
    if (clientAborted || e?.name === "APIUserAbortError" || e?.name === "AbortError") {
      // Will be handled below as a stop, not an error.
    } else {
      errorMessage = e?.message || "AI request failed";
      safeWrite(`data: ${JSON.stringify({ type: "error", message: errorMessage })}\n\n`);
    }
  }

  // Persist the assistant message — even if partial — so the user can see what
  // was generated before they hit Stop. Add a discreet marker for clarity.
  const persistedContent = clientAborted
    ? (fullResponse || "_(no response generated)_") + "\n\n_⏹ Stopped by user._"
    : errorMessage
      ? (fullResponse ? fullResponse + "\n\n" : "") + `_Error: ${errorMessage}_`
      : fullResponse;

  await db.insert(messages).values({
    conversationId: paramsParsed.data.id,
    role: "assistant",
    content: persistedContent,
    images: [],
    appliedFiles,
  });

  serverDone = true;
  req.off("close", onClientClose);
  safeWrite(
    `data: ${JSON.stringify({
      type: "done",
      appliedFiles,
      stopped: clientAborted,
    })}\n\n`,
  );
  if (!res.writableEnded) {
    try { res.end(); } catch { /* ignore */ }
  }
});

export default router;
