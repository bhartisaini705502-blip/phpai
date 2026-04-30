import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2, History, RotateCcw, Plus, Trash2, ChevronDown, ChevronRight, Plus as PlusIcon, Minus, FileEdit } from "lucide-react";

export type Checkpoint = {
  id: number;
  projectId: number;
  label: string;
  trigger: string;
  fileCount: number;
  createdAt: string;
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  onRestored: () => void;
}

const triggerStyles: Record<string, string> = {
  edit: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  create: "bg-green-500/15 text-green-700 dark:text-green-300",
  delete: "bg-red-500/15 text-red-700 dark:text-red-300",
  rename: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
  generate: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "pre-generate": "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  "pre-restore": "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  manual: "bg-secondary text-secondary-foreground",
  auto: "bg-secondary text-secondary-foreground",
};

function relativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

type DiffResult = {
  added: string[];
  removed: string[];
  modified: Array<{ path: string; currentContent: string; checkpointContent: string }>;
  unchangedCount: number;
};

export function CheckpointsDialog({ open, onOpenChange, projectId, onRestored }: Props) {
  const [items, setItems] = useState<Checkpoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [diffById, setDiffById] = useState<Record<number, DiffResult | "loading" | { error: string }>>({});

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/checkpoints`);
      if (!res.ok) throw new Error(`Failed to load checkpoints (${res.status})`);
      const data: Checkpoint[] = await res.json();
      setItems(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  const handleRestore = async (cp: Checkpoint) => {
    if (!confirm(
      `Restore checkpoint "${cp.label}"?\n\n` +
      `This replaces the current ${items[0]?.fileCount ?? 0} file(s) with the ${cp.fileCount} file(s) from this checkpoint. ` +
      `A new "Before restore" checkpoint will be saved first so you can undo.`
    )) return;
    setRestoringId(cp.id);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/checkpoints/${cp.id}/restore`, {
        method: "POST",
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({} as { error?: string }));
        throw new Error(j.error || `Restore failed (${res.status})`);
      }
      await load();
      onRestored();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRestoringId(null);
    }
  };

  const handleCreate = async () => {
    const label = prompt("Label for this checkpoint:", "Manual checkpoint");
    if (!label) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/checkpoints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      if (!res.ok) throw new Error(`Failed to create checkpoint (${res.status})`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const toggleDiff = async (cp: Checkpoint) => {
    if (expandedId === cp.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(cp.id);
    if (diffById[cp.id] && diffById[cp.id] !== "loading") return; // cached
    setDiffById((d) => ({ ...d, [cp.id]: "loading" }));
    try {
      const res = await fetch(`/api/projects/${projectId}/checkpoints/${cp.id}/diff`);
      if (!res.ok) throw new Error(`Failed to load diff (${res.status})`);
      const data: DiffResult = await res.json();
      setDiffById((d) => ({ ...d, [cp.id]: data }));
    } catch (e) {
      setDiffById((d) => ({ ...d, [cp.id]: { error: (e as Error).message } }));
    }
  };

  const handleDelete = async (cp: Checkpoint) => {
    if (!confirm(`Delete checkpoint "${cp.label}"? This cannot be undone.`)) return;
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/checkpoints/${cp.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`Failed to delete (${res.status})`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History size={18} /> Checkpoints
          </DialogTitle>
          <DialogDescription>
            A checkpoint is automatically saved before every change. Restore any point to roll back your project.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded">
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <Button size="sm" variant="outline" className="gap-2" onClick={handleCreate} disabled={creating}>
            {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Save current state
          </Button>
        </div>

        <ScrollArea className="h-[420px] border rounded-md">
          {loading ? (
            <div className="flex items-center justify-center h-32 text-muted-foreground">
              <Loader2 size={18} className="animate-spin mr-2" /> Loading…
            </div>
          ) : items.length === 0 ? (
            <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
              No checkpoints yet. They appear automatically as you edit.
            </div>
          ) : (
            <ul className="divide-y">
              {items.map((cp) => {
                const expanded = expandedId === cp.id;
                const diff = diffById[cp.id];
                return (
                  <li key={cp.id} className="hover:bg-muted/40">
                    <div className="p-3 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => toggleDiff(cp)}
                        className="text-muted-foreground hover:text-foreground shrink-0"
                        title={expanded ? "Hide changes" : "Preview changes vs current"}
                      >
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm truncate">{cp.label}</span>
                          <span
                            className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded ${
                              triggerStyles[cp.trigger] ?? triggerStyles.auto
                            }`}
                          >
                            {cp.trigger}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {cp.fileCount} file{cp.fileCount === 1 ? "" : "s"} ·{" "}
                          {relativeTime(cp.createdAt)} ·{" "}
                          {new Date(cp.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="default"
                        className="gap-1.5"
                        disabled={restoringId === cp.id}
                        onClick={() => handleRestore(cp)}
                        title="Restore this checkpoint"
                      >
                        {restoringId === cp.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <RotateCcw size={13} />
                        )}
                        Restore
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => handleDelete(cp)}
                        title="Delete checkpoint"
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                    {expanded && (
                      <div className="px-4 pb-3 -mt-1">
                        {diff === "loading" || !diff ? (
                          <div className="text-xs text-muted-foreground flex items-center gap-2 py-2">
                            <Loader2 size={12} className="animate-spin" /> Computing diff…
                          </div>
                        ) : "error" in diff ? (
                          <div className="text-xs text-destructive py-2">{diff.error}</div>
                        ) : (
                          <DiffSummary diff={diff} />
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollArea>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DiffSummary({ diff }: { diff: DiffResult }) {
  const totalChanges = diff.added.length + diff.removed.length + diff.modified.length;
  if (totalChanges === 0) {
    return (
      <div className="text-xs text-muted-foreground py-2">
        No changes — current project matches this checkpoint exactly.
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <span>
          Restoring would: <strong className="text-foreground">{totalChanges}</strong> change
          {totalChanges === 1 ? "" : "s"}
        </span>
        <span>·</span>
        <span>{diff.unchangedCount} unchanged</span>
      </div>
      <ul className="border rounded-md bg-background/50 max-h-60 overflow-auto divide-y">
        {diff.added.map((p) => (
          <li key={`a-${p}`} className="px-2.5 py-1.5 text-xs flex items-center gap-2">
            <PlusIcon size={11} className="text-emerald-500" />
            <span className="text-[10px] uppercase tracking-wide text-emerald-600 dark:text-emerald-400 font-semibold w-14">
              re-add
            </span>
            <span className="font-mono truncate">{p}</span>
          </li>
        ))}
        {diff.modified.map((m) => (
          <li key={`m-${m.path}`} className="px-2.5 py-1.5 text-xs flex items-center gap-2">
            <FileEdit size={11} className="text-blue-500" />
            <span className="text-[10px] uppercase tracking-wide text-blue-600 dark:text-blue-400 font-semibold w-14">
              revert
            </span>
            <span className="font-mono truncate">{m.path}</span>
          </li>
        ))}
        {diff.removed.map((p) => (
          <li key={`r-${p}`} className="px-2.5 py-1.5 text-xs flex items-center gap-2">
            <Minus size={11} className="text-rose-500" />
            <span className="text-[10px] uppercase tracking-wide text-rose-600 dark:text-rose-400 font-semibold w-14">
              delete
            </span>
            <span className="font-mono truncate">{p}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
