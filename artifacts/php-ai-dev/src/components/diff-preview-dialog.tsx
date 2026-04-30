import { useMemo } from "react";
import { diffLines } from "diff";
import { FileCode, X, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filePath: string;
  oldContent: string;
  newContent: string;
  onConfirm: () => void;
  applying?: boolean;
}

export function DiffPreviewDialog({
  open,
  onOpenChange,
  filePath,
  oldContent,
  newContent,
  onConfirm,
  applying,
}: Props) {
  const parts = useMemo(
    () => (open ? diffLines(oldContent, newContent) : []),
    [open, oldContent, newContent]
  );

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const p of parts) {
      const lines = p.value.split("\n").filter((_, i, arr) => i < arr.length - 1 || arr[i] !== "").length;
      if (p.added) added += lines;
      else if (p.removed) removed += lines;
    }
    return { added, removed };
  }, [parts]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <FileCode size={16} className="text-primary" />
            <span className="font-mono">{filePath}</span>
            <span className="ml-2 text-emerald-400 text-xs">+{stats.added}</span>
            <span className="text-red-400 text-xs">−{stats.removed}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-auto rounded-md border border-border bg-[#0d1117] font-mono text-[12px] leading-5">
          {parts.length === 0 ? (
            <div className="p-6 text-center text-muted-foreground italic">No differences.</div>
          ) : (
            parts.map((part, idx) => {
              const lines = part.value.split("\n");
              if (lines[lines.length - 1] === "") lines.pop();
              const cls = part.added
                ? "bg-emerald-500/10 text-emerald-200"
                : part.removed
                ? "bg-red-500/10 text-red-200 line-through opacity-80"
                : "text-muted-foreground/80";
              const prefix = part.added ? "+" : part.removed ? "−" : " ";
              return (
                <div key={idx}>
                  {lines.map((line, i) => (
                    <div key={i} className={`flex ${cls}`}>
                      <span className="w-6 text-center select-none opacity-50 shrink-0">{prefix}</span>
                      <span className="whitespace-pre-wrap break-all px-2">{line || "\u00a0"}</span>
                    </div>
                  ))}
                </div>
              );
            })
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={applying} className="gap-1.5">
            <X size={14} /> Cancel
          </Button>
          <Button onClick={onConfirm} disabled={applying} className="gap-1.5">
            <Wand2 size={14} /> {applying ? "Applying..." : "Apply Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
