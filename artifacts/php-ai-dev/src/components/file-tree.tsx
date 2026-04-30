import { useState, useMemo } from "react";
import {
  ChevronRight, ChevronDown, FileCode, FileText, FileJson, Folder, FolderOpen,
  Image as ImageIcon, Code, Settings, FilePlus, FolderPlus, Pencil, Trash2,
} from "lucide-react";
import { PhpFile } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

interface FileTreeProps {
  files: PhpFile[];
  activeFileId: number | null;
  onFileSelect: (id: number) => void;
  isLoading?: boolean;
  onCreateFile?: (path: string) => Promise<void>;
  onDeleteFile?: (file: PhpFile) => Promise<void>;
  onRenameFile?: (file: PhpFile, newPath: string) => Promise<void>;
}

interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  file?: PhpFile;
  children: Record<string, FileNode>;
}

function buildTree(files: PhpFile[]): FileNode {
  const root: FileNode = { name: "root", path: "", isDirectory: true, children: {} };
  for (const file of files) {
    const parts = file.path.split("/");
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const currentPath = parts.slice(0, i + 1).join("/");
      if (!current.children[part]) {
        current.children[part] = {
          name: part,
          path: currentPath,
          isDirectory: !isLast,
          file: isLast ? file : undefined,
          children: {},
        };
      }
      current = current.children[part];
    }
  }
  return root;
}

function getFileIcon(filename: string) {
  if (filename.endsWith('.php')) return <FileCode size={14} className="text-indigo-400" />;
  if (filename.endsWith('.json')) return <FileJson size={14} className="text-green-400" />;
  if (filename.endsWith('.md')) return <FileText size={14} className="text-muted-foreground" />;
  if (filename.endsWith('.env') || filename.endsWith('.gitignore')) return <Settings size={14} className="text-muted-foreground" />;
  if (filename.match(/\.(png|jpe?g|svg|gif|ico)$/)) return <ImageIcon size={14} className="text-blue-400" />;
  if (filename.endsWith('.css') || filename.endsWith('.js') || filename.endsWith('.ts')) return <Code size={14} className="text-yellow-400" />;
  return <FileText size={14} className="text-muted-foreground" />;
}

export function FileTree({
  files, activeFileId, onFileSelect, isLoading,
  onCreateFile, onDeleteFile, onRenameFile,
}: FileTreeProps) {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set(["", "src", "public", "app"]));

  const toggleFolder = (path: string) => {
    const newExpanded = new Set(expandedFolders);
    if (newExpanded.has(path)) newExpanded.delete(path);
    else newExpanded.add(path);
    setExpandedFolders(newExpanded);
  };

  const tree = useMemo(() => buildTree(files), [files]);

  const promptCreate = async (parentDir: string) => {
    if (!onCreateFile) return;
    const suggested = parentDir ? `${parentDir}/newfile.php` : "newfile.php";
    const path = window.prompt("New file path (relative to project root):", suggested);
    if (!path) return;
    try {
      await onCreateFile(path.trim());
      // expand parent so the new file is visible
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (parent) {
        const newSet = new Set(expandedFolders);
        newSet.add(parent);
        setExpandedFolders(newSet);
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to create file");
    }
  };

  const promptRename = async (file: PhpFile) => {
    if (!onRenameFile) return;
    const path = window.prompt("Rename file to:", file.path);
    if (!path || path === file.path) return;
    try {
      await onRenameFile(file, path.trim());
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to rename");
    }
  };

  const handleDelete = async (file: PhpFile) => {
    if (!onDeleteFile) return;
    if (!confirm(`Delete ${file.path}? This cannot be undone.`)) return;
    try {
      await onDeleteFile(file);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to delete");
    }
  };

  const renderNode = (node: FileNode, level = 0) => {
    const isExpanded = expandedFolders.has(node.path);

    const sortedChildren = Object.values(node.children).sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.localeCompare(b.name);
    });

    const row = level > 0 ? (
      <div
        className={cn(
          "flex items-center gap-1.5 px-2 py-1 cursor-pointer text-sm font-mono hover:bg-white/5 transition-colors group",
          node.file?.id === activeFileId ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"
        )}
        style={{ paddingLeft: `${level * 12 + 4}px` }}
        onClick={() => {
          if (node.isDirectory) toggleFolder(node.path);
          else if (node.file) onFileSelect(node.file.id);
        }}
      >
        {node.isDirectory ? (
          <>
            <span className="opacity-50 group-hover:opacity-100 transition-opacity mr-0.5">
              {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </span>
            {isExpanded ? <FolderOpen size={14} className="text-blue-400/70" /> : <Folder size={14} className="text-blue-400/70" />}
            <span className="truncate select-none">{node.name}</span>
          </>
        ) : (
          <>
            <span className="w-3.5 mr-0.5"></span>
            {getFileIcon(node.name)}
            <span className="truncate select-none">{node.name}</span>
          </>
        )}
      </div>
    ) : null;

    const wrappedRow = level > 0 ? (
      <ContextMenu>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          {node.isDirectory ? (
            <>
              <ContextMenuItem onClick={() => promptCreate(node.path)} className="gap-2">
                <FilePlus size={14} /> New File in {node.name}/
              </ContextMenuItem>
              <ContextMenuItem onClick={() => promptCreate(`${node.path}/newfolder`)} className="gap-2">
                <FolderPlus size={14} /> New File in subfolder
              </ContextMenuItem>
            </>
          ) : node.file ? (
            <>
              <ContextMenuItem onClick={() => promptRename(node.file!)} className="gap-2">
                <Pencil size={14} /> Rename
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                onClick={() => handleDelete(node.file!)}
                className="gap-2 text-destructive focus:text-destructive"
              >
                <Trash2 size={14} /> Delete
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
    ) : null;

    return (
      <div key={node.path} className="w-full">
        {wrappedRow}
        {(!node.path || isExpanded) && sortedChildren.length > 0 && (
          <div className="flex flex-col">
            {sortedChildren.map(child => renderNode(child, level + 1))}
          </div>
        )}
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className="h-full w-full p-4 space-y-3">
        {[1, 2, 3, 4, 5].map(i => (
          <div key={i} className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-white/5 animate-pulse" />
            <div className="h-3 w-2/3 rounded bg-white/5 animate-pulse" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col overflow-hidden text-sm">
      <div className="px-4 py-2 border-b border-border/50 font-semibold text-xs tracking-wider text-muted-foreground uppercase flex-shrink-0 flex items-center justify-between">
        <span>Explorer</span>
        {onCreateFile && (
          <Button
            size="icon"
            variant="ghost"
            className="h-5 w-5"
            onClick={() => promptCreate("")}
            title="New file"
          >
            <FilePlus size={12} />
          </Button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto py-2 pb-10">
        {files.length === 0 ? (
          <div className="h-full w-full flex flex-col items-center justify-center p-4 text-center opacity-50">
            <Folder size={32} className="mb-2" />
            <p className="text-sm font-medium mb-3">No files yet</p>
            {onCreateFile && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => promptCreate("")}>
                <FilePlus size={12} /> New file
              </Button>
            )}
          </div>
        ) : (
          renderNode(tree)
        )}
      </div>
    </div>
  );
}
