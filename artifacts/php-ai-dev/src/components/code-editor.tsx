import { useState, useEffect, useCallback, useRef } from "react";
import Editor, { OnMount } from "@monaco-editor/react";
import { PhpFile } from "@workspace/api-client-react";
import { FileCode, FileJson, FileText, Code, Settings, Save, Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface CodeEditorProps {
  file: PhpFile;
  projectId: number;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function getLanguage(filename: string) {
  if (filename.endsWith(".php")) return "php";
  if (filename.endsWith(".json")) return "json";
  if (filename.endsWith(".md")) return "markdown";
  if (filename.endsWith(".css")) return "css";
  if (filename.endsWith(".js")) return "javascript";
  if (filename.endsWith(".ts")) return "typescript";
  if (filename.endsWith(".html")) return "html";
  if (filename.endsWith(".xml")) return "xml";
  if (filename.endsWith(".sql")) return "sql";
  if (filename.endsWith(".sh") || filename.endsWith(".bash")) return "shell";
  return "plaintext";
}

function getFileIcon(filename: string) {
  if (filename.endsWith(".php")) return <FileCode size={16} className="text-indigo-400" />;
  if (filename.endsWith(".json")) return <FileJson size={16} className="text-green-400" />;
  if (filename.endsWith(".md")) return <FileText size={16} className="text-muted-foreground" />;
  if (filename.endsWith(".env") || filename.endsWith(".gitignore")) return <Settings size={16} className="text-muted-foreground" />;
  if (filename.endsWith(".css") || filename.endsWith(".js") || filename.endsWith(".ts")) return <Code size={16} className="text-yellow-400" />;
  return <FileText size={16} className="text-muted-foreground" />;
}

export function CodeEditor({ file, projectId, onSaved, onDirtyChange }: CodeEditorProps) {
  const language = getLanguage(file.path);
  const [value, setValue] = useState(file.content || "");
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const valueRef = useRef(value);
  const isDirtyRef = useRef(isDirty);
  const fileIdRef = useRef(file.id);
  const onSavedRef = useRef(onSaved);
  const projectIdRef = useRef(projectId);
  // Track the server's last-known updatedAt for optimistic-concurrency (B2).
  // Bumped whenever we successfully save so consecutive saves don't 409.
  const updatedAtRef = useRef<string | undefined>((file as any).updatedAt);

  useEffect(() => {
    // Reset on file switch only; preserve unsaved edits across background refetches
    if (fileIdRef.current !== file.id) {
      setValue(file.content || "");
      setIsDirty(false);
      fileIdRef.current = file.id;
    } else if (!isDirtyRef.current && (file.content || "") !== valueRef.current) {
      // Same file, no unsaved edits, but content changed externally (e.g., chat Apply) — sync
      setValue(file.content || "");
    }
  }, [file.id, file.content]);

  useEffect(() => { valueRef.current = value; }, [value]);
  useEffect(() => { isDirtyRef.current = isDirty; onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  useEffect(() => { onSavedRef.current = onSaved; }, [onSaved]);
  useEffect(() => { projectIdRef.current = projectId; }, [projectId]);
  // Browser-level guard against accidental tab close / refresh with unsaved edits.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  const doSave = useCallback(async () => {
    if (!isDirtyRef.current) return;
    const targetFileId = fileIdRef.current;
    const targetProjectId = projectIdRef.current;
    const contentSnapshot = valueRef.current;
    setIsSaving(true);
    try {
      const res = await fetch(`/api/projects/${targetProjectId}/files/${targetFileId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: contentSnapshot,
          ifUnchangedSince: updatedAtRef.current,
        }),
      });
      // 409 = file changed under us (e.g. AI auto-applied a new version while
      // we were editing). Surface the conflict explicitly so users don't lose
      // either side silently.
      if (res.status === 409) {
        const body = await res.json().catch(() => ({}));
        const overwrite = window.confirm(
          "This file was changed (likely by the AI) while you were editing.\n\n" +
          "OK = overwrite their changes with yours\n" +
          "Cancel = keep their version and discard your unsaved edits",
        );
        if (overwrite) {
          updatedAtRef.current = body.currentUpdatedAt;
          // Re-attempt the save with the fresh stamp.
          const retry = await fetch(`/api/projects/${targetProjectId}/files/${targetFileId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: contentSnapshot, ifUnchangedSince: body.currentUpdatedAt }),
          });
          if (!retry.ok) throw new Error("Save failed");
          const saved = await retry.json();
          updatedAtRef.current = saved.updatedAt;
        } else {
          // Drop our edits — refetch so onSaved can pull fresh content.
          updatedAtRef.current = body.currentUpdatedAt;
          setValue(body.currentContent ?? valueRef.current);
        }
        if (fileIdRef.current === targetFileId) setIsDirty(false);
        onSavedRef.current?.();
        return;
      }
      if (!res.ok) throw new Error("Save failed");
      const saved = await res.json().catch(() => null);
      if (saved?.updatedAt) updatedAtRef.current = saved.updatedAt;
      // Only flip dirty off if user hasn't typed during save AND we're still on same file
      if (fileIdRef.current === targetFileId && valueRef.current === contentSnapshot) {
        setIsDirty(false);
      }
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1500);
      onSavedRef.current?.();
    } catch (err) {
      console.error("Failed to save file", err);
      alert("Failed to save file. Please try again.");
    } finally {
      setIsSaving(false);
    }
  }, []);

  const handleEditorMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      doSave();
    });
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#0d1117] text-white">
      {/* Tabs / Header */}
      <div className="flex items-stretch bg-[#010409] border-b border-border/20 shrink-0">
        <div className="flex items-center gap-2 px-4 py-2.5 bg-[#0d1117] border-t-2 border-t-primary border-r border-border/20 font-mono text-sm shadow-sm cursor-default min-w-[120px]">
          {getFileIcon(file.path)}
          <span className="truncate">{file.path.split("/").pop()}</span>
          {isDirty && <span className="ml-1 w-1.5 h-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-2 px-2">
          <Button
            size="sm"
            variant={isDirty ? "default" : "ghost"}
            className="h-7 gap-1.5 text-xs"
            onClick={doSave}
            disabled={!isDirty || isSaving}
            title="Save (Ctrl/Cmd + S)"
          >
            {isSaving ? (
              <Loader2 size={12} className="animate-spin" />
            ) : justSaved ? (
              <Check size={12} className="text-emerald-400" />
            ) : (
              <Save size={12} />
            )}
            {isSaving ? "Saving" : justSaved ? "Saved" : "Save"}
          </Button>
        </div>
      </div>

      {/* Breadcrumb */}
      <div className="flex items-center px-4 py-1.5 bg-[#0d1117] border-b border-border/10 text-xs font-mono text-muted-foreground opacity-70 shrink-0">
        {file.path.split("/").map((part, i, arr) => (
          <span key={i} className="flex items-center">
            <span className="hover:text-white cursor-pointer transition-colors">{part}</span>
            {i < arr.length - 1 && <span className="mx-1 opacity-50">/</span>}
          </span>
        ))}
      </div>

      {/* Editor */}
      <div className="flex-1 overflow-hidden">
        <Editor
          height="100%"
          language={language}
          theme="vs-dark"
          value={value}
          onChange={(v) => {
            setValue(v ?? "");
            setIsDirty((v ?? "") !== (file.content || ""));
          }}
          onMount={handleEditorMount}
          options={{
            fontSize: 13,
            fontFamily:
              "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            renderWhitespace: "selection",
            tabSize: 4,
            insertSpaces: true,
            automaticLayout: true,
            padding: { top: 12, bottom: 12 },
            smoothScrolling: true,
            cursorBlinking: "smooth",
            roundedSelection: true,
          }}
        />
      </div>
    </div>
  );
}
