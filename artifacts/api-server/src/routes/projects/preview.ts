import { Router } from "express";
import { db } from "@workspace/db";
import { phpFiles, phpProjects, type DatabaseConfig } from "@workspace/db";
import { decryptSecret } from "../../lib/crypto";
import { eq } from "drizzle-orm";
import { spawn, type ChildProcess } from "child_process";
import { mkdir, writeFile, rm } from "fs/promises";
import { join, resolve, relative } from "path";
import { tmpdir } from "os";
import http from "http";

const router = Router();

interface PreviewServer {
  port: number;
  process: ChildProcess;
  tempDir: string;
  projectId: number;
  startedAt: Date;
  logs: string[];
  redactSecrets?: string[];
  /**
   * C2: Error groups. PHP error/notice/warning lines are deduped by signature
   * (message + file + line, with timestamps & request IDs stripped). Each
   * group keeps a count + first/last-seen timestamps + sample raw line.
   */
  errorGroups: Map<string, {
    signature: string;
    sample: string;
    level: "error" | "warning" | "notice" | "deprecated" | "fatal";
    count: number;
    firstSeen: string;
    lastSeen: string;
  }>;
}

const MAX_LOG_LINES = 200;
const MAX_ERROR_GROUPS = 50;

// PHP error patterns: "PHP Fatal error:  Uncaught Error: ... in /path/file.php:42"
// Also dev-server lines like "[Wed Apr 23 10:00:00 2026] PHP Warning:  ..."
const PHP_ERROR_RE =
  /PHP\s+(Fatal error|Parse error|Warning|Notice|Deprecated|Strict|Recoverable fatal error)(?:\s*:\s*)([^\n]+?)(?:\s+in\s+(\/[^\s:]+|\S+\.php)(?::|\s+on\s+line\s+)(\d+))?$/i;

function classifyLevel(rawLevel: string): "error" | "warning" | "notice" | "deprecated" | "fatal" {
  const l = rawLevel.toLowerCase();
  if (l.includes("fatal") || l.includes("parse")) return "fatal";
  if (l.includes("warning") || l.includes("recoverable")) return "warning";
  if (l.includes("notice") || l.includes("strict")) return "notice";
  if (l.includes("deprecated")) return "deprecated";
  return "error";
}

function trackError(server: PreviewServer, line: string) {
  // Strip the bracketed dev-server timestamp prefix before matching, so the
  // signature is stable across requests: "[Wed Apr 23 10:00:00 2026] PHP ..."
  const stripped = line.replace(/^\[[^\]]+\]\s*/, "");
  const m = stripped.match(PHP_ERROR_RE);
  if (!m) return;
  const [, rawLevel, message, file, lineNo] = m;
  const sig = `${rawLevel.toLowerCase()}|${message.trim()}|${file ?? ""}|${lineNo ?? ""}`;
  const now = new Date().toISOString();
  const existing = server.errorGroups.get(sig);
  if (existing) {
    existing.count++;
    existing.lastSeen = now;
    return;
  }
  if (server.errorGroups.size >= MAX_ERROR_GROUPS) {
    // Evict the oldest by lastSeen to keep memory bounded.
    let oldestSig: string | null = null;
    let oldestStamp = Infinity;
    for (const [k, v] of server.errorGroups) {
      const t = Date.parse(v.lastSeen);
      if (t < oldestStamp) { oldestStamp = t; oldestSig = k; }
    }
    if (oldestSig) server.errorGroups.delete(oldestSig);
  }
  server.errorGroups.set(sig, {
    signature: sig,
    sample: stripped,
    level: classifyLevel(rawLevel),
    count: 1,
    firstSeen: now,
    lastSeen: now,
  });
}
function redact(line: string, secrets: string[] | undefined): string {
  if (!secrets || secrets.length === 0) return line;
  let out = line;
  for (const s of secrets) {
    if (!s || s.length < 3) continue;
    // Replace globally; escape regex metachars
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "g"), "***REDACTED***");
  }
  return out;
}
function pushLog(server: PreviewServer, chunk: string) {
  const lines = chunk.split(/\r?\n/).filter((l) => l.length > 0);
  for (const line of lines) {
    const safe = redact(line, server.redactSecrets);
    server.logs.push(`[${new Date().toISOString().slice(11, 19)}] ${safe}`);
    trackError(server, safe);
  }
  if (server.logs.length > MAX_LOG_LINES) {
    server.logs.splice(0, server.logs.length - MAX_LOG_LINES);
  }
}

const previewServers = new Map<number, PreviewServer>();

export function getRunningPreview(projectId: number): PreviewServer | undefined {
  return previewServers.get(projectId);
}

function resolveInsideTemp(tempDir: string, filePath: string): string | null {
  // Defense-in-depth: even though the route layer validates incoming paths via
  // isSafePath, file rows in the DB may originate from generation/import flows
  // that bypass that gate. Containment-check the final resolved path.
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.length > 1024) return null;
  if (filePath.includes("\\") || filePath.startsWith("/")) return null;
  if (filePath.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  const tempReal = resolve(tempDir);
  const full = resolve(tempReal, filePath);
  const rel = relative(tempReal, full);
  if (rel === "" || rel.startsWith("..") || rel.startsWith("/")) return null;
  return full;
}

export async function syncFileToPreview(
  projectId: number,
  filePath: string,
  content: string,
): Promise<void> {
  // Best-effort: never throw out of this helper. The DB is already the source
  // of truth; preview sync is a nice-to-have. Swallowing keeps CRUD endpoints
  // honest about what they actually committed.
  try {
    const server = previewServers.get(projectId);
    if (!server) return;
    const full = resolveInsideTemp(server.tempDir, filePath);
    if (!full) return;
    const lastSlash = full.lastIndexOf("/");
    await mkdir(full.substring(0, lastSlash), { recursive: true });
    await writeFile(full, content, "utf-8");
  } catch (err) {
    console.error("[preview-sync] write failed", { projectId, filePath, err });
  }
}

export async function removeFileFromPreview(projectId: number, filePath: string): Promise<void> {
  try {
    const server = previewServers.get(projectId);
    if (!server) return;
    const full = resolveInsideTemp(server.tempDir, filePath);
    if (!full) return;
    await rm(full, { force: true });
  } catch (err) {
    console.error("[preview-sync] remove failed", { projectId, filePath, err });
  }
}
let nextPort = 8300;

function getNextPort(): number {
  return nextPort++;
}

async function writeProjectFiles(projectId: number, tempDir: string): Promise<string[]> {
  const files = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  const paths: string[] = [];

  for (const file of files) {
    const filePath = join(tempDir, file.path);
    const lastSlash = filePath.lastIndexOf("/");
    const dirPath = filePath.substring(0, lastSlash);
    await mkdir(dirPath, { recursive: true });
    await writeFile(filePath, file.content, "utf-8");
    paths.push(file.path);
  }

  return paths;
}

router.post("/:id/preview/start", async (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  if (isNaN(projectId)) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }

  const existing = previewServers.get(projectId);
  if (existing) {
    existing.process.kill("SIGTERM");
    previewServers.delete(projectId);
    await rm(existing.tempDir, { recursive: true, force: true });
  }

  const files = await db.select().from(phpFiles).where(eq(phpFiles.projectId, projectId));
  if (files.length === 0) {
    res.status(400).json({ error: "No files to preview" });
    return;
  }

  const port = getNextPort();
  const tempDir = join(tmpdir(), `php-preview-${projectId}-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });

  const filePaths = await writeProjectFiles(projectId, tempDir);
  const hasPublicDir = filePaths.some((f) => f.startsWith("public/"));
  const docRoot = hasPublicDir ? join(tempDir, "public") : tempDir;
  await mkdir(docRoot, { recursive: true });

  // Load project's database config and translate to env vars for the PHP process
  const [project] = await db.select().from(phpProjects).where(eq(phpProjects.id, projectId));
  const dbConfig: DatabaseConfig | null = project?.databaseConfig ?? null;
  const dbEnv: Record<string, string> = {};
  if (dbConfig && dbConfig.driver) {
    dbEnv.DB_DRIVER = dbConfig.driver;
    if (dbConfig.host) dbEnv.DB_HOST = dbConfig.host;
    if (dbConfig.port) dbEnv.DB_PORT = String(dbConfig.port);
    if (dbConfig.name) dbEnv.DB_NAME = dbConfig.name;
    if (dbConfig.user) dbEnv.DB_USER = dbConfig.user;
    if (dbConfig.pass) dbEnv.DB_PASS = decryptSecret(dbConfig.pass);
  } else {
    dbEnv.DB_DRIVER = "sqlite";
  }

  // D3: PHP preview hardening (in-process, best-effort).
  // - Disable shell-out functions so generated PHP can't pivot to the host.
  // - Cap memory + execution time so a runaway script can't DOS the box.
  // - Hide PHP version banner, suppress error-content leaks to clients.
  // - Pass a SCRUBBED env: only PATH + LANG + the explicit DB_* vars we built.
  //   This stops generated code from reading SESSION_SECRET, DATABASE_URL, etc.
  const hardenedFlags = [
    "-d", "disable_functions=exec,shell_exec,passthru,proc_open,popen,system,pcntl_exec,proc_get_status,proc_terminate,proc_nice,proc_close",
    "-d", "max_execution_time=10",
    "-d", "memory_limit=128M",
    "-d", "post_max_size=8M",
    "-d", "upload_max_filesize=4M",
    "-d", "expose_php=Off",
    "-d", "display_errors=Off",
    "-d", "log_errors=On",
    "-d", "allow_url_fopen=Off",
    "-d", "allow_url_include=Off",
  ];
  const scrubbedEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    LANG: process.env.LANG ?? "C.UTF-8",
    HOME: tempDir, // confine $HOME to the project temp dir
    ...dbEnv,
  };
  const phpProcess = spawn(
    "php",
    [...hardenedFlags, "-S", `127.0.0.1:${port}`, "-t", docRoot],
    {
      cwd: tempDir,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      env: scrubbedEnv,
    },
  );

  const server: PreviewServer = {
    port,
    process: phpProcess,
    tempDir,
    projectId,
    startedAt: new Date(),
    logs: [],
    redactSecrets: dbConfig?.pass ? [dbConfig.pass] : [],
    errorGroups: new Map(),
  };
  previewServers.set(projectId, server);

  phpProcess.stderr?.setEncoding("utf-8");
  phpProcess.stderr?.on("data", (chunk: string) => pushLog(server, chunk));
  phpProcess.stdout?.setEncoding("utf-8");
  phpProcess.stdout?.on("data", (chunk: string) => pushLog(server, chunk));

  phpProcess.on("exit", (code) => {
    if (previewServers.get(projectId) === server) {
      previewServers.delete(projectId);
    }
    rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  // Poll until PHP server accepts connections (up to 5 seconds)
  const ready = await new Promise<boolean>((resolve) => {
    let attempts = 0;
    const maxAttempts = 20;
    const interval = setInterval(() => {
      attempts++;
      const probe = http.request({ hostname: "127.0.0.1", port, path: "/", method: "GET" }, () => {
        clearInterval(interval);
        resolve(true);
      });
      probe.on("error", () => {
        if (attempts >= maxAttempts) {
          clearInterval(interval);
          resolve(false);
        }
      });
      probe.end();
    }, 250);
  });

  if (!ready) {
    phpProcess.kill("SIGTERM");
    previewServers.delete(projectId);
    await rm(tempDir, { recursive: true, force: true });
    res.status(500).json({ error: "PHP server failed to start within timeout" });
    return;
  }

  res.json({
    success: true,
    port,
    proxyUrl: `/api/projects/${projectId}/preview/proxy/`,
  });
});

router.post("/:id/preview/stop", async (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  const server = previewServers.get(projectId);

  if (server) {
    server.process.kill("SIGTERM");
    previewServers.delete(projectId);
    await rm(server.tempDir, { recursive: true, force: true });
  }

  res.json({ success: true });
});

router.get("/:id/preview/status", (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  const server = previewServers.get(projectId);
  res.json({ running: !!server, port: server?.port ?? null });
});

router.get("/:id/preview/logs", (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  const server = previewServers.get(projectId);
  // C2: include grouped error summary alongside raw lines so the UI can show
  // a "5 occurrences" badge instead of a wall of identical errors.
  const errorGroups = server
    ? Array.from(server.errorGroups.values()).sort((a, b) => b.count - a.count)
    : [];
  res.json({ running: !!server, logs: server?.logs ?? [], errorGroups });
});

router.post("/:id/preview/logs/clear", (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  const server = previewServers.get(projectId);
  if (server) {
    server.logs.length = 0;
    server.errorGroups.clear();
  }
  res.json({ success: true, running: !!server });
});

router.use("/:id/preview/proxy", (req, res) => {
  const projectId = parseInt(req.params.id, 10);
  const server = previewServers.get(projectId);

  if (!server) {
    res
      .status(503)
      .set("Content-Type", "text/html")
      .send(
        `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        body{font-family:monospace;background:#0d1117;color:#c9d1d9;padding:3rem;text-align:center}
        h2{color:#f85149}p{color:#8b949e}
      </style></head><body>
        <h2>Preview server not running</h2>
        <p>Click the <strong>Start Preview</strong> button to boot the PHP server.</p>
      </body></html>`
      );
    return;
  }

  const proxyPath = req.path === "" ? "/" : req.path;
  const queryString = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  const fullPath = proxyPath + queryString;

  // The Express body-parsers (json + urlencoded) have already consumed the
  // request body for POST/PUT/PATCH. Re-serialize so we can forward it with
  // the correct Content-Length to PHP's built-in server (which doesn't
  // handle chunked transfer encoding well).
  const hasBody = ["POST", "PUT", "PATCH"].includes(req.method);
  let bodyBuffer: Buffer | null = null;
  if (hasBody) {
    const ct = String(req.headers["content-type"] ?? "");
    const raw = (req as { body?: unknown }).body;
    if (raw && typeof raw === "object" && Object.keys(raw as Record<string, unknown>).length > 0) {
      if (ct.includes("application/json")) {
        bodyBuffer = Buffer.from(JSON.stringify(raw), "utf-8");
      } else if (ct.includes("application/x-www-form-urlencoded")) {
        bodyBuffer = Buffer.from(
          new URLSearchParams(raw as Record<string, string>).toString(),
          "utf-8",
        );
      }
    } else if (typeof raw === "string" && raw.length > 0) {
      bodyBuffer = Buffer.from(raw, "utf-8");
    }
  }

  const forwardHeaders: Record<string, string | string[]> = { ...req.headers } as Record<string, string | string[]>;
  forwardHeaders.host = `127.0.0.1:${server.port}`;
  forwardHeaders["x-forwarded-for"] = req.ip ?? "127.0.0.1";
  delete forwardHeaders["content-length"];
  delete forwardHeaders["transfer-encoding"];
  if (bodyBuffer) {
    forwardHeaders["content-length"] = String(bodyBuffer.length);
  }

  const options: http.RequestOptions = {
    hostname: "127.0.0.1",
    port: server.port,
    path: fullPath,
    method: req.method,
    headers: forwardHeaders,
  };

  const proxyReq = http.request(options, (proxyRes) => {
    const contentType = proxyRes.headers["content-type"] ?? "";
    const isHtml = contentType.includes("text/html");

    const responseHeaders = { ...proxyRes.headers };
    delete responseHeaders["transfer-encoding"];

    if (isHtml) {
      let body = "";
      proxyRes.setEncoding("utf-8");
      proxyRes.on("data", (chunk: string) => {
        body += chunk;
      });
      proxyRes.on("end", () => {
        const baseTag = `<base href="/api/projects/${projectId}/preview/proxy/">`;
        const injected = body.replace(/<head([^>]*)>/i, `<head$1>${baseTag}`);
        res.writeHead(proxyRes.statusCode ?? 200, {
          ...responseHeaders,
          "content-type": "text/html; charset=utf-8",
          "content-length": Buffer.byteLength(injected, "utf-8"),
        });
        res.end(injected);
      });
    } else {
      res.writeHead(proxyRes.statusCode ?? 200, responseHeaders);
      proxyRes.pipe(res);
    }
  });

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      res
        .status(502)
        .set("Content-Type", "text/html")
        .send(
          `<!DOCTYPE html><html><head><style>
          body{font-family:monospace;background:#0d1117;color:#c9d1d9;padding:3rem}
          h2{color:#f85149}pre{background:#161b22;padding:1rem;border-radius:6px;color:#8b949e}
        </style></head><body>
          <h2>PHP Server Error</h2><pre>${err.message}</pre>
        </body></html>`
        );
    }
  });

  if (bodyBuffer) {
    proxyReq.end(bodyBuffer);
  } else {
    proxyReq.end();
  }
});

process.on("exit", () => {
  for (const server of previewServers.values()) {
    server.process.kill("SIGTERM");
  }
});

export default router;
