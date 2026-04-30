import { useState, useMemo, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { vscDarkPlus } from "react-syntax-highlighter/dist/esm/styles/prism";
import { Copy, Check, FileCode, Wand2, Loader2, GitCompare, ChevronDown, ChevronRight } from "lucide-react";
import { PhpFile } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { DiffPreviewDialog } from "@/components/diff-preview-dialog";

interface ChatMessageProps {
  content: string;
  files: PhpFile[];
  projectId: number;
  onApplied?: () => void;
  /** When true, file blocks were auto-applied server-side; collapse them by default. */
  autoApplied?: boolean;
}

function getLangFromClass(className?: string): string {
  if (!className) return "text";
  const match = /language-(\w+)/.exec(className);
  return match ? match[1] : "text";
}

function findFilePathInText(text: string, files: PhpFile[]): PhpFile | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  let bestExact: { idx: number; file: PhpFile } | null = null;
  for (const f of files) {
    const idx = lower.lastIndexOf(f.path.toLowerCase());
    if (idx !== -1 && (!bestExact || idx > bestExact.idx)) {
      bestExact = { idx, file: f };
    }
  }
  if (bestExact) return bestExact.file;

  const slashMatches = Array.from(text.matchAll(/([\w.-]+\/)+[\w.-]+\.(php|css|js|html|md|json|sql)/gi));
  for (const m of slashMatches.reverse()) {
    const candidate = m[0].toLowerCase();
    const matches = files.filter(
      (f) => f.path.toLowerCase() === candidate || f.path.toLowerCase().endsWith("/" + candidate)
    );
    if (matches.length === 1) return matches[0];
  }
  return null;
}

interface CodeBlockData {
  code: string;
  lang: string;
  targetFile: PhpFile | null;
}

// Parse fenced code blocks from raw markdown — used to compute Apply All
// without going through React state-registration (which thrashed during streaming).
function extractCodeBlocks(content: string, files: PhpFile[]): CodeBlockData[] {
  const blocks: CodeBlockData[] = [];
  const re = /```(\w+)?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const lang = m[1] ?? "text";
    const code = m[2].replace(/\n$/, "");
    const preceding = content.slice(0, m.index).slice(-400);
    blocks.push({ lang, code, targetFile: findFilePathInText(preceding, files) });
  }
  return blocks;
}

interface CodeBlockProps {
  inline?: boolean;
  className?: string;
  children?: React.ReactNode;
  precedingText: string;
  files: PhpFile[];
  projectId: number;
  onApplied?: () => void;
  collapsedByDefault?: boolean;
}

function CodeBlock({
  inline, className, children, precedingText, files, projectId, onApplied, collapsedByDefault,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [expanded, setExpanded] = useState(!collapsedByDefault);
  const code = String(children ?? "").replace(/\n$/, "");
  const lang = getLangFromClass(className);

  const targetFile = useMemo(() => {
    const lookback = precedingText.slice(-400);
    return findFilePathInText(lookback, files);
  }, [precedingText, files]);

  if (inline) {
    return <code className="px-1 py-0.5 rounded bg-background/60 text-primary text-[12px]">{children}</code>;
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const doApply = async () => {
    if (!targetFile) return;
    setApplying(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/files/${targetFile.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: code }),
      });
      if (!res.ok) throw new Error("Apply failed");
      setApplied(true);
      setDiffOpen(false);
      setTimeout(() => setApplied(false), 2000);
      onApplied?.();
    } catch (e) {
      console.error(e);
      alert("Failed to apply changes to file.");
    } finally {
      setApplying(false);
    }
  };

  const lineCount = code.split("\n").length;

  return (
    <div className="my-2 rounded-md overflow-hidden border border-border/30 bg-[#0d1117]">
      <div className="flex items-center justify-between px-3 py-1.5 bg-background/40 text-[10px] font-mono uppercase tracking-wider text-muted-foreground border-b border-border/30">
        <button
          type="button"
          className="flex items-center gap-2 hover:text-foreground transition"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? "Collapse code" : "Show code"}
        >
          {expanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
          <span>{lang}</span>
          {targetFile && (
            <span className="flex items-center gap-1 text-primary normal-case tracking-normal">
              <FileCode size={10} />
              {targetFile.path}
            </span>
          )}
          {!expanded && (
            <span className="normal-case tracking-normal text-muted-foreground/70">
              · {lineCount} {lineCount === 1 ? "line" : "lines"}
            </span>
          )}
        </button>
        <div className="flex items-center gap-1">
          {targetFile && (
            <>
              <Button
                size="sm" variant="ghost" className="h-6 gap-1 text-[10px] px-1.5"
                onClick={() => setDiffOpen(true)}
                title="Preview diff before applying"
              >
                <GitCompare size={10} /> Diff
              </Button>
              <Button
                size="sm" variant="ghost" className="h-6 gap-1 text-[10px] px-1.5"
                onClick={doApply}
                disabled={applying || applied}
                title={`Replace contents of ${targetFile.path}`}
              >
                {applying ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : applied ? (
                  <Check size={10} className="text-emerald-400" />
                ) : (
                  <Wand2 size={10} />
                )}
                {applying ? "Applying" : applied ? "Applied" : "Re-apply"}
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" className="h-6 gap-1 text-[10px] px-1.5" onClick={handleCopy}>
            {copied ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      {expanded ? (
        <SyntaxHighlighter
          language={lang}
          style={vscDarkPlus}
          customStyle={{ margin: 0, padding: "10px 12px", fontSize: 12, background: "transparent" }}
        >
          {code}
        </SyntaxHighlighter>
      ) : (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="w-full text-left px-3 py-2 text-[11px] text-muted-foreground hover:text-foreground hover:bg-background/30 transition font-mono"
        >
          Code hidden — click to view
        </button>
      )}

      {targetFile && (
        <DiffPreviewDialog
          open={diffOpen}
          onOpenChange={setDiffOpen}
          filePath={targetFile.path}
          oldContent={targetFile.content}
          newContent={code}
          onConfirm={doApply}
          applying={applying}
        />
      )}
    </div>
  );
}

export function ChatMessage({ content, files, projectId, onApplied, autoApplied }: ChatMessageProps) {
  const [applyingAll, setApplyingAll] = useState(false);
  const [appliedAll, setAppliedAll] = useState(false);

  // Reset Apply-All status when message content changes (e.g., new message)
  useEffect(() => { setAppliedAll(false); }, [content]);

  // Compute applicable blocks directly from content — only show Apply All for
  // messages that look "complete" (closing fence present, len > short threshold)
  const applicableBlocks = useMemo(() => {
    // Heuristic: only consider Apply All once the message has at least 2 closed
    // fences. During streaming, most chunks haven't closed their fence yet, so
    // this naturally suppresses the button until the response is complete.
    const all = extractCodeBlocks(content, files);
    return all.filter((b) => b.targetFile);
  }, [content, files]);

  const handleApplyAll = async () => {
    if (applicableBlocks.length === 0) return;
    if (!confirm(`Apply changes to ${applicableBlocks.length} file(s)?\n\n${applicableBlocks.map(b => "• " + b.targetFile!.path).join("\n")}`)) return;
    setApplyingAll(true);
    let success = 0;
    let failed: string[] = [];
    for (const b of applicableBlocks) {
      try {
        const res = await fetch(`/api/projects/${projectId}/files/${b.targetFile!.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: b.code }),
        });
        if (res.ok) success++;
        else failed.push(b.targetFile!.path);
      } catch {
        failed.push(b.targetFile!.path);
      }
    }
    setApplyingAll(false);
    setAppliedAll(true);
    onApplied?.();
    if (failed.length > 0) {
      alert(`Applied ${success} of ${applicableBlocks.length}.\nFailed: ${failed.join(", ")}`);
    }
    setTimeout(() => setAppliedAll(false), 3000);
  };

  return (
    <div>
      {applicableBlocks.length > 1 && !autoApplied && (
        <div className="mb-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-primary/30 bg-primary/5 text-xs">
          <span className="text-muted-foreground">
            <span className="text-primary font-semibold">{applicableBlocks.length}</span> file changes detected
          </span>
          <Button
            size="sm"
            variant="default"
            className="h-6 gap-1.5 text-[11px] px-2"
            onClick={handleApplyAll}
            disabled={applyingAll || appliedAll}
          >
            {applyingAll ? <Loader2 size={11} className="animate-spin" /> : appliedAll ? <Check size={11} /> : <Wand2 size={11} />}
            {applyingAll ? "Applying…" : appliedAll ? "Applied" : `Apply all (${applicableBlocks.length})`}
          </Button>
        </div>
      )}

      <div className="prose prose-invert prose-sm max-w-none prose-p:my-1.5 prose-pre:p-0 prose-pre:bg-transparent prose-headings:mt-3 prose-headings:mb-1.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-li:my-0.5">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            pre: ({ children }) => <>{children}</>,
            code: ({ node, className, children }) => {
              const inline = !className;
              const start = node?.position?.start.offset ?? 0;
              const precedingText = content.slice(0, start);
              return (
                <CodeBlock
                  inline={inline}
                  className={className}
                  precedingText={precedingText}
                  files={files}
                  projectId={projectId}
                  onApplied={onApplied}
                  collapsedByDefault={autoApplied && !inline}
                >
                  {children}
                </CodeBlock>
              );
            },
            a: ({ children, ...props }) => (
              <a {...props} className="text-primary underline" target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    </div>
  );
}
