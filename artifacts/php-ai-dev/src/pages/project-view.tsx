import { useState, useEffect, useRef } from "react";
import { useParams, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { 
  useGetProject, 
  getGetProjectQueryKey,
  useListProjectFiles,
  getListProjectFilesQueryKey,
  useDeleteProject,
  getListProjectsQueryKey
} from "@workspace/api-client-react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { FileTree } from "@/components/file-tree";
import { CodeEditor } from "@/components/code-editor";
import { ChatPanel, type ChatPanelHandle } from "@/components/chat-panel";
import { Bug, Eraser } from "lucide-react";
import {
  Loader2, Terminal, AlertCircle, Trash2, Sparkles, Play,
  MonitorPlay, Square, RefreshCw, ExternalLink, Download, FileWarning, ChevronDown, ChevronUp,
  Database, History,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatabaseSettingsDialog } from "@/components/database-settings-dialog";
import { CheckpointsDialog } from "@/components/checkpoints-dialog";
import type { PhpFile } from "@workspace/api-client-react";

export default function ProjectView() {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const projectId = parseInt(params.id || "0", 10);
  const queryClient = useQueryClient();
  
  const [activeFileId, setActiveFileIdRaw] = useState<number | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const hasAutoStarted = useRef(false);
  const editorDirtyRef = useRef(false);
  const previewReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Wrap setActiveFileId so unsaved Monaco edits prompt before being abandoned.
  const setActiveFileId = (next: number | null) => {
    if (editorDirtyRef.current && next !== activeFileId) {
      const ok = window.confirm(
        "You have unsaved changes in the current file.\n\nDiscard them and switch?"
      );
      if (!ok) return;
      editorDirtyRef.current = false;
    }
    setActiveFileIdRaw(next);
  };

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [previewLogs, setPreviewLogs] = useState<string[]>([]);
  const [dbSettingsOpen, setDbSettingsOpen] = useState(false);
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);
  const chatRef = useRef<ChatPanelHandle>(null);
  const logsScrollRef = useRef<HTMLDivElement>(null);
  const hasAutoOpenedLogsRef = useRef(false);

  const errorLineRegex = /\b(error|fatal|exception|warning|deprecated|parse error)\b/i;
  const errorLogLines = previewLogs
    .map((line, idx) => ({ line, idx }))
    .filter((x) => errorLineRegex.test(x.line));

  const debugSingleError = (line: string) => {
    const prompt = `I'm getting this PHP error in the live preview. Please look at my code and fix it.

Error log line:
\`\`\`
${line}
\`\`\`

Please tell me which file is broken, why, and provide the corrected file content.`;
    chatRef.current?.prefill(prompt, { autoSend: true });
  };

  const debugAllErrors = () => {
    if (errorLogLines.length === 0) return;
    const lines = errorLogLines.slice(-20).map((x) => x.line).join("\n");
    const prompt = `I'm seeing the following errors/warnings in my PHP live preview logs. Please debug them — identify the root cause(s), tell me which files are broken, and provide complete corrected file contents I can apply.

\`\`\`
${lines}
\`\`\``;
    chatRef.current?.prefill(prompt, { autoSend: true });
  };

  const clearLogs = async () => {
    setPreviewLogs([]);
    hasAutoOpenedLogsRef.current = false;
    try {
      await fetch(`/api/projects/${projectId}/preview/logs/clear`, { method: "POST" });
    } catch {/* ignore */}
  };

  const handleCreateFile = async (path: string) => {
    const res = await fetch(`/api/projects/${projectId}/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content: "" }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({} as { error?: string }));
      throw new Error(j.error || "Failed to create file");
    }
    const created = await res.json();
    await refetchFiles();
    setActiveFileId(created.id);
  };

  const handleDeleteFile = async (file: PhpFile) => {
    const res = await fetch(`/api/projects/${projectId}/files/${file.id}`, { method: "DELETE" });
    if (!res.ok) {
      const j = await res.json().catch(() => ({} as { error?: string }));
      throw new Error(j.error || "Failed to delete file");
    }
    if (activeFileId === file.id) setActiveFileId(null);
    await refetchFiles();
  };

  const handleRenameFile = async (file: PhpFile, newPath: string) => {
    const res = await fetch(`/api/projects/${projectId}/files/${file.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: newPath }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({} as { error?: string }));
      throw new Error(j.error || "Failed to rename file");
    }
    await refetchFiles();
  };

  const restartPreviewIfRunning = async () => {
    if (!previewOpen || !previewUrl) return;
    setPreviewLoading(true);
    try {
      await fetch(`/api/projects/${projectId}/preview/stop`, { method: "POST" });
      const res = await fetch(`/api/projects/${projectId}/preview/start`, { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setPreviewUrl(data.proxyUrl);
        if (iframeRef.current) iframeRef.current.src = data.proxyUrl;
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const { data: project, isLoading: projectLoading, refetch: refetchProject } = useGetProject(projectId, {
    query: {
      enabled: !!projectId,
      queryKey: getGetProjectQueryKey(projectId)
    }
  });

  const { data: files, isLoading: filesLoading, refetch: refetchFiles } = useListProjectFiles(projectId, {
    query: {
      enabled: !!projectId,
      queryKey: getListProjectFilesQueryKey(projectId)
    }
  });

  const deleteProject = useDeleteProject();

  const handleDelete = () => {
    if (confirm("Are you sure you want to delete this project?")) {
      stopPreview();
      deleteProject.mutate(
        { id: projectId },
        {
          onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
            setLocation("/");
          }
        }
      );
    }
  };

  const startGeneration = async () => {
    if (!project || isGenerating) return;
    setIsGenerating(true);
    setGenerationError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: project.description }),
      });
      if (!response.ok) throw new Error("Failed to start generation");
      const reader = response.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = decoder.decode(value, { stream: true }).split('\n');
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              if (data.type === 'file') {
                refetchFiles();
              } else if (data.type === 'error') {
                setGenerationError(data.message || "Generation failed");
              } else if (data.done) {
                refetchProject();
                refetchFiles();
                setIsGenerating(false);
                queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
              }
            } catch (e) {
              console.error("Error parsing SSE data", e);
            }
          }
        }
      }
    } catch (err) {
      console.error(err);
      setGenerationError("Generation failed. Please try again.");
      setIsGenerating(false);
      refetchProject();
    }
  };

  const startPreview = async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewOpen(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/preview/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Failed to start preview' }));
        throw new Error(err.error || 'Failed to start preview server');
      }
      const data = await res.json();
      setPreviewUrl(data.proxyUrl);
    } catch (err: unknown) {
      setPreviewError(err instanceof Error ? err.message : 'Failed to start preview');
    } finally {
      setPreviewLoading(false);
    }
  };

  const stopPreview = async () => {
    if (previewUrl) {
      fetch(`/api/projects/${projectId}/preview/stop`, { method: 'POST' }).catch(() => {});
    }
    setPreviewUrl(null);
    setPreviewOpen(false);
    setPreviewError(null);
  };

  const refreshPreview = () => {
    if (iframeRef.current) {
      iframeRef.current.src = iframeRef.current.src;
    }
  };

  useEffect(() => {
    if (!previewOpen || !previewUrl) return;
    let cancelled = false;
    const fetchLogs = async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/preview/logs`);
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          const logs: string[] = data.logs || [];
          setPreviewLogs(logs);
          // Auto-open logs panel the first time an error appears so the user notices.
          if (!hasAutoOpenedLogsRef.current && logs.some((l) => errorLineRegex.test(l))) {
            hasAutoOpenedLogsRef.current = true;
            setLogsOpen(true);
          }
        }
      } catch {
        /* ignore */
      }
    };
    fetchLogs();
    const interval = setInterval(fetchLogs, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOpen, previewUrl, projectId]);

  // Auto-scroll logs panel to bottom when new logs arrive
  useEffect(() => {
    if (logsOpen && logsScrollRef.current) {
      logsScrollRef.current.scrollTop = logsScrollRef.current.scrollHeight;
    }
  }, [previewLogs, logsOpen]);

  const handleDownload = () => {
    window.open(`/api/projects/${projectId}/download`, "_blank");
  };

  const togglePreview = () => {
    if (previewOpen) {
      stopPreview();
    } else {
      startPreview();
    }
  };

  useEffect(() => {
    if (
      !hasAutoStarted.current &&
      project &&
      project.status === "idle" &&
      files !== undefined &&
      files.length === 0 &&
      !isGenerating
    ) {
      hasAutoStarted.current = true;
      startGeneration();
    }
  }, [project, files]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        fetch(`/api/projects/${projectId}/preview/stop`, { method: 'POST' }).catch(() => {});
      }
    };
  }, []);

  const activeFile = files?.find(f => f.id === activeFileId);
  const hasFiles = (files?.length ?? 0) > 0;
  const isCompleted = project?.status === 'completed';

  if (projectLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center bg-background flex-col gap-4">
        <AlertCircle className="h-12 w-12 text-destructive" />
        <h2 className="text-xl font-bold">Project not found</h2>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-background overflow-hidden text-foreground">
      <header className="flex h-14 items-center justify-between border-b border-border bg-card px-4 shrink-0">
        <div className="flex items-center gap-3">
          <Terminal className="text-primary" size={20} />
          <h1 className="font-semibold font-mono tracking-tight">{project.name}</h1>
          <div className={`px-2 py-0.5 text-[10px] uppercase font-bold rounded tracking-wider ${
            project.status === 'generating' ? 'bg-primary/20 text-primary animate-pulse' :
            project.status === 'completed' ? 'bg-emerald-500/20 text-emerald-500' :
            project.status === 'error' ? 'bg-destructive/20 text-destructive' :
            'bg-secondary text-secondary-foreground'
          }`}>
            {isGenerating ? 'generating' : project.status}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => setCheckpointsOpen(true)}
            title="View and restore checkpoints"
          >
            <History size={15} />
            Checkpoints
          </Button>
          {hasFiles && (
            <>
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => setDbSettingsOpen(true)}
                title="Configure database (SQLite / MySQL / PostgreSQL)"
              >
                <Database size={15} />
                Database
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={handleDownload}
                title="Download project as ZIP"
              >
                <Download size={15} />
                Download
              </Button>
            </>
          )}
          {isCompleted && hasFiles && (
            <Button
              variant={previewOpen ? "default" : "outline"}
              size="sm"
              className="gap-2"
              onClick={togglePreview}
              disabled={previewLoading}
            >
              {previewLoading ? (
                <Loader2 size={15} className="animate-spin" />
              ) : previewOpen ? (
                <Square size={15} />
              ) : (
                <MonitorPlay size={15} />
              )}
              {previewLoading ? 'Starting…' : previewOpen ? 'Stop Preview' : 'Live Preview'}
            </Button>
          )}
          <Button
            variant="destructive"
            size="sm"
            className="gap-2"
            onClick={handleDelete}
            disabled={deleteProject.isPending}
          >
            {deleteProject.isPending ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
            Delete
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-hidden h-[calc(100vh-3.5rem)]">
        <PanelGroup direction="vertical">
          <Panel defaultSize={previewOpen ? 60 : 100} minSize={30}>
            <PanelGroup direction="horizontal">
              <Panel defaultSize={20} minSize={15} className="bg-[#18181b] border-r border-border">
                <FileTree
                  files={files || []}
                  activeFileId={activeFileId}
                  onFileSelect={setActiveFileId}
                  isLoading={filesLoading}
                  onCreateFile={handleCreateFile}
                  onDeleteFile={handleDeleteFile}
                  onRenameFile={handleRenameFile}
                />
              </Panel>

              <PanelResizeHandle className="w-1 bg-border hover:bg-primary transition-colors cursor-col-resize" />

              <Panel defaultSize={50} minSize={30} className="bg-[#0d1117] flex flex-col">
                {activeFile ? (
                  <CodeEditor
                    file={activeFile}
                    projectId={projectId}
                    onSaved={() => refetchFiles()}
                    onDirtyChange={(d) => { editorDirtyRef.current = d; }}
                  />
                ) : isGenerating ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-5">
                    <Sparkles size={48} className="text-primary animate-pulse" />
                    <div>
                      <p className="font-mono text-sm font-semibold text-foreground">Generating PHP project…</p>
                      <p className="text-xs text-muted-foreground mt-2">The AI is writing your code. Files will appear in the explorer as they are generated.</p>
                    </div>
                    <div className="flex gap-1.5 mt-2">
                      {[0, 150, 300].map((delay) => (
                        <span key={delay} className="w-2 h-2 rounded-full bg-primary animate-bounce" style={{ animationDelay: `${delay}ms` }} />
                      ))}
                    </div>
                  </div>
                ) : generationError ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-4">
                    <AlertCircle size={48} className="text-destructive" />
                    <div>
                      <p className="font-semibold text-foreground">Generation failed</p>
                      <p className="text-xs text-muted-foreground mt-1">{generationError}</p>
                    </div>
                    <Button onClick={startGeneration} className="gap-2 mt-2">
                      <Play size={16} />
                      Retry Generation
                    </Button>
                  </div>
                ) : !hasFiles ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-4">
                    <Sparkles size={48} className="text-primary/50" />
                    <div>
                      <p className="font-mono text-sm font-semibold text-foreground">Ready to generate</p>
                      <p className="text-xs text-muted-foreground mt-2">Start the AI to generate your PHP project files.</p>
                    </div>
                    <Button onClick={startGeneration} className="gap-2 mt-2">
                      <Sparkles size={16} />
                      Generate Project Code
                    </Button>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground p-8 text-center gap-4 opacity-50">
                    <Terminal size={48} className="text-muted-foreground/50" />
                    <p className="font-mono text-sm">Select a file from the explorer to view its contents.</p>
                  </div>
                )}
              </Panel>

              <PanelResizeHandle className="w-1 bg-border hover:bg-primary transition-colors cursor-col-resize" />

              <Panel defaultSize={30} minSize={20} className="bg-card flex flex-col border-l border-border">
                <ChatPanel
                  projectId={projectId}
                  files={files || []}
                  onFilesUpdated={() => {
                    refetchFiles();
                    // Debounced auto-reload so the iframe doesn't thrash when
                    // multiple files are applied in quick succession.
                    if (previewOpen && iframeRef.current) {
                      if (previewReloadTimerRef.current) clearTimeout(previewReloadTimerRef.current);
                      previewReloadTimerRef.current = setTimeout(() => {
                        if (iframeRef.current) {
                          // Toggle src to force a real reload (cache-busted by query bump).
                          const cur = iframeRef.current.src;
                          iframeRef.current.src = cur;
                        }
                      }, 600);
                    }
                  }}
                />
              </Panel>
            </PanelGroup>
          </Panel>

          {previewOpen && (
            <>
              <PanelResizeHandle className="h-1 bg-border hover:bg-primary transition-colors cursor-row-resize" />
              <Panel defaultSize={40} minSize={20} className="flex flex-col bg-[#0d1117] border-t border-border">
                <div className="flex items-center justify-between px-3 py-1.5 bg-card border-b border-border shrink-0">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
                    <MonitorPlay size={13} className="text-emerald-400" />
                    <span className="text-emerald-400 font-semibold">Live Preview</span>
                    {previewUrl && (
                      <span className="opacity-50">— PHP 8.4 Built-in Server</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {previewUrl && (
                      <>
                        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={refreshPreview} title="Refresh">
                          <RefreshCw size={12} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => window.open(previewUrl, '_blank')}
                          title="Open in new tab"
                        >
                          <ExternalLink size={12} />
                        </Button>
                      </>
                    )}
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={stopPreview} title="Close preview">
                      <Square size={12} />
                    </Button>
                  </div>
                </div>

                <div className="flex-1 overflow-hidden flex flex-col">
                  <div className="flex-1 overflow-hidden">
                  {previewLoading && (
                    <div className="flex h-full items-center justify-center gap-3 text-muted-foreground">
                      <Loader2 size={18} className="animate-spin text-primary" />
                      <span className="text-sm font-mono">Starting PHP server…</span>
                    </div>
                  )}
                  {previewError && (
                    <div className="flex h-full flex-col items-center justify-center gap-3 text-center p-6">
                      <AlertCircle size={32} className="text-destructive" />
                      <p className="text-sm font-semibold text-foreground">Preview failed to start</p>
                      <p className="text-xs text-muted-foreground">{previewError}</p>
                      <Button size="sm" onClick={startPreview} className="gap-2 mt-1">
                        <Play size={14} />
                        Try Again
                      </Button>
                    </div>
                  )}
                  {previewUrl && !previewLoading && !previewError && (
                    <iframe
                      ref={iframeRef}
                      src={previewUrl}
                      className="w-full h-full border-0 bg-white"
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                      title="PHP Live Preview"
                    />
                  )}
                  </div>
                  {previewUrl && (
                    <div className="border-t border-border bg-[#010409] shrink-0">
                      <div className="w-full flex items-center justify-between px-3 py-1 text-[11px] font-mono text-muted-foreground">
                        <button
                          type="button"
                          className="flex items-center gap-1.5 hover:text-foreground transition-colors"
                          onClick={() => setLogsOpen(o => !o)}
                        >
                          <FileWarning size={11} className={errorLogLines.length > 0 ? "text-red-400" : previewLogs.length > 0 ? "text-amber-400" : ""} />
                          PHP Server Logs
                          {previewLogs.length > 0 && (
                            <span className={errorLogLines.length > 0 ? "text-red-400" : "text-amber-400"}>
                              ({previewLogs.length}{errorLogLines.length > 0 ? `, ${errorLogLines.length} err` : ""})
                            </span>
                          )}
                          {logsOpen ? <ChevronDown size={11} /> : <ChevronUp size={11} />}
                        </button>
                        <div className="flex items-center gap-1">
                          {errorLogLines.length > 0 && (
                            <button
                              type="button"
                              className="flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[10px] font-medium transition-colors"
                              onClick={debugAllErrors}
                              title="Send all errors to AI for debugging"
                            >
                              <Bug size={10} />
                              Debug with AI
                            </button>
                          )}
                          {previewLogs.length > 0 && (
                            <button
                              type="button"
                              className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-muted/50 text-muted-foreground hover:text-foreground text-[10px] transition-colors"
                              onClick={clearLogs}
                              title="Clear logs"
                            >
                              <Eraser size={10} />
                            </button>
                          )}
                        </div>
                      </div>
                      {logsOpen && (
                        <div ref={logsScrollRef} className="max-h-32 overflow-auto px-3 py-2 text-[11px] font-mono text-muted-foreground space-y-0.5 border-t border-border/40">
                          {previewLogs.length === 0 ? (
                            <div className="opacity-50 italic">No log output yet.</div>
                          ) : (
                            previewLogs.slice(-50).map((line, i) => {
                              const isError = errorLineRegex.test(line);
                              const colorClass = /\b(error|fatal|exception|parse error)\b/i.test(line)
                                ? "text-red-400"
                                : /\b(warning|deprecated)\b/i.test(line)
                                  ? "text-amber-400"
                                  : "";
                              return (
                                <div key={i} className={`group flex items-start gap-2 ${colorClass}`}>
                                  <span className="flex-1 break-all whitespace-pre-wrap">{line}</span>
                                  {isError && (
                                    <button
                                      type="button"
                                      onClick={() => debugSingleError(line)}
                                      title="Ask AI to fix this error"
                                      className="opacity-0 group-hover:opacity-100 shrink-0 px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[10px] font-medium transition-opacity flex items-center gap-1"
                                    >
                                      <Bug size={9} />
                                      Fix
                                    </button>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>

      <DatabaseSettingsDialog
        projectId={projectId}
        open={dbSettingsOpen}
        onOpenChange={setDbSettingsOpen}
        onSaved={restartPreviewIfRunning}
      />
      <CheckpointsDialog
        projectId={projectId}
        open={checkpointsOpen}
        onOpenChange={setCheckpointsOpen}
        onRestored={async () => {
          await refetchFiles();
          await refetchProject();
          await restartPreviewIfRunning();
        }}
      />
    </div>
  );
}
