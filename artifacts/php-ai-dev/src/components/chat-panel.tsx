import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import { Send, Bot, User, Sparkles, Loader2, ImagePlus, X, FileCode, Check, Plus, Square, Undo2 } from "lucide-react";
import {
  useListOpenaiConversations,
  useCreateOpenaiConversation,
  useListOpenaiMessages,
  getListOpenaiMessagesQueryKey,
  PhpFile,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChatMessage } from "@/components/chat-message";

interface ChatPanelProps {
  projectId: number;
  files: PhpFile[];
  onFilesUpdated?: () => void;
}

export interface ChatPanelHandle {
  prefill: (text: string, opts?: { autoSend?: boolean }) => void;
}

type AppliedFile = { path: string; action: "created" | "updated" };

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB raw file
const MAX_IMAGES = 4;
const IMAGE_DOWNSCALE_MAX = 1600; // longest edge

// Downscale large images and re-encode to JPEG (or PNG for transparent sources).
// Falls back to the original data URL if anything goes wrong (offline canvas, etc.).
async function fileToOptimizedDataUrl(file: File): Promise<string> {
  const original = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Failed to read image"));
    r.readAsDataURL(file);
  });
  // GIFs may be animated — leave them alone.
  if (file.type === "image/gif") return original;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("decode failed"));
      i.src = original;
    });
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    const scale = longest > IMAGE_DOWNSCALE_MAX ? IMAGE_DOWNSCALE_MAX / longest : 1;
    if (scale === 1 && file.size < 600 * 1024) return original; // already small enough
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.drawImage(img, 0, 0, w, h);
    // PNGs may carry transparency we don't want to lose; everything else → JPEG.
    const outType = file.type === "image/png" ? "image/png" : "image/jpeg";
    const quality = outType === "image/jpeg" ? 0.85 : undefined;
    const out = canvas.toDataURL(outType, quality);
    // Only adopt the optimized version if it's actually smaller.
    return out.length < original.length ? out : original;
  } catch {
    return original;
  }
}

async function hashDataUrl(url: string): Promise<string> {
  // Fast non-crypto hash for dedup (size + 64-byte sample).
  const sample = url.length > 256 ? url.slice(0, 128) + url.slice(-128) : url;
  let h = 0;
  for (let i = 0; i < sample.length; i++) h = ((h << 5) - h + sample.charCodeAt(i)) | 0;
  return `${url.length}:${h}`;
}

export const ChatPanel = forwardRef<ChatPanelHandle, ChatPanelProps>(
  function ChatPanel({ projectId, files, onFilesUpdated }, ref) {
    const [conversationId, setConversationId] = useState<number | null>(null);
    const [input, setInput] = useState("");
    const [isSending, setIsSending] = useState(false);
    const [streamingMessage, setStreamingMessage] = useState<string | null>(null);
    const [streamingApplied, setStreamingApplied] = useState<AppliedFile[]>([]);
    const [streamingErrors, setStreamingErrors] = useState<Array<{ path: string; error: string }>>([]);
    const [streamingStatus, setStreamingStatus] = useState<string>("");
    const [pendingImages, setPendingImages] = useState<string[]>([]); // data URLs
    const [imageError, setImageError] = useState<string | null>(null);

    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const pendingAutoSendRef = useRef(false);
    const abortRef = useRef<AbortController | null>(null);
    const [undoingId, setUndoingId] = useState<number | null>(null);

    const { data: conversations, isLoading: conversationsLoading } = useListOpenaiConversations();
    const createConversation = useCreateOpenaiConversation();

    useEffect(() => {
      if (!conversationsLoading && conversations) {
        const title = `Project ${projectId} Chat`;
        const existing = conversations.find((c) => c.title === title);
        if (existing) {
          setConversationId(existing.id);
        } else {
          createConversation.mutate(
            { data: { title } },
            { onSuccess: (conv) => setConversationId(conv.id) }
          );
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [conversations, conversationsLoading, projectId]);

    const { data: messages, refetch: refetchMessages } = useListOpenaiMessages(conversationId || 0, {
      query: {
        enabled: !!conversationId,
        queryKey: getListOpenaiMessagesQueryKey(conversationId || 0),
      },
    });

    useEffect(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }, [messages, streamingMessage, streamingApplied, streamingStatus, streamingErrors]);

    const handleAddImages = async (selected: FileList | File[] | null) => {
      if (!selected) return;
      setImageError(null);
      const list = Array.from(selected);
      const next = [...pendingImages];
      const seen = new Set<string>();
      for (const url of next) seen.add(await hashDataUrl(url));
      let dupes = 0;
      for (const f of list) {
        if (next.length >= MAX_IMAGES) {
          setImageError(`You can attach at most ${MAX_IMAGES} images per message.`);
          break;
        }
        if (!f.type.startsWith("image/")) {
          setImageError("Only image files are supported.");
          continue;
        }
        if (f.size > MAX_IMAGE_BYTES) {
          setImageError(`"${f.name}" is over 5 MB.`);
          continue;
        }
        try {
          const url = await fileToOptimizedDataUrl(f);
          const h = await hashDataUrl(url);
          if (seen.has(h)) {
            dupes++;
            continue;
          }
          seen.add(h);
          next.push(url);
        } catch (e) {
          setImageError((e as Error).message);
        }
      }
      if (dupes > 0 && next.length > 0) {
        setImageError(`Skipped ${dupes} duplicate image${dupes === 1 ? "" : "s"}.`);
      }
      setPendingImages(next);
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imgs: File[] = [];
      for (const it of Array.from(items)) {
        if (it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) imgs.push(f);
        }
      }
      if (imgs.length > 0) {
        e.preventDefault();
        void handleAddImages(imgs);
      }
    };

    const removeImage = (idx: number) => {
      setPendingImages((cur) => cur.filter((_, i) => i !== idx));
    };

    const handleSend = async (override?: string) => {
      const messageContent = (override ?? input).trim();
      if ((!messageContent && pendingImages.length === 0) || !conversationId || isSending) return;
      const imagesToSend = pendingImages.slice();
      if (override === undefined) {
        setInput("");
        setPendingImages([]);
      }
      setIsSending(true);
      setStreamingMessage("");
      setStreamingApplied([]);
      setStreamingErrors([]);
      setStreamingStatus("Sending…");
      setImageError(null);

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const response = await fetch(`/api/openai/conversations/${conversationId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: messageContent || "(see attached image)", images: imagesToSend }),
          signal: ctrl.signal,
        });

        if (!response.ok) throw new Error("Failed to send message");
        const reader = response.body?.getReader();
        if (!reader) return;

        const decoder = new TextDecoder();
        let buffer = "";
        let completeMessage = "";
        const localApplied: AppliedFile[] = [];

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";

          for (const evt of events) {
            const line = evt.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            const dataStr = line.slice(6);
            if (dataStr === "[DONE]") continue;
            try {
              const data = JSON.parse(dataStr);
              // New protocol: typed events. Fall back to old `{content}` shape.
              if (data.type === "text" && typeof data.content === "string") {
                completeMessage += data.content;
                setStreamingMessage(completeMessage);
              } else if (data.type === "status" && typeof data.message === "string") {
                setStreamingStatus(data.message);
              } else if (data.type === "file_applied") {
                localApplied.push({ path: data.path, action: data.action });
                setStreamingApplied([...localApplied]);
                setStreamingStatus(
                  `${data.action === "created" ? "Created" : "Updated"} ${data.path}`
                );
                onFilesUpdated?.();
              } else if (data.type === "file_error") {
                setStreamingErrors((cur) => [...cur, { path: data.path ?? "(unknown)", error: data.error ?? "Failed to apply" }]);
                setStreamingStatus(`Failed to apply ${data.path}`);
              } else if (data.type === "user_echo") {
                /* no-op for now; messages refetch will show it */
              } else if (data.type === "error") {
                completeMessage += `\n\n_Error: ${data.message}_`;
                setStreamingMessage(completeMessage);
              } else if (data.type === "done") {
                if (data.stopped) {
                  setStreamingStatus("Stopped");
                }
              } else if (typeof data.content === "string") {
                // Legacy shape
                completeMessage += data.content;
                setStreamingMessage(completeMessage);
              }
            } catch (e) {
              console.error("SSE parse error", e, dataStr);
            }
          }
        }

        setStreamingMessage(null);
        setStreamingApplied([]);
        setStreamingErrors([]);
        setStreamingStatus("");
        await refetchMessages();
        onFilesUpdated?.();
      } catch (error) {
        const aborted = (error as { name?: string })?.name === "AbortError" || ctrl.signal.aborted;
        if (aborted) {
          // Server-side req.on("close") will persist the partial; just refetch.
          setStreamingMessage(null);
          setStreamingApplied([]);
          setStreamingErrors([]);
          setStreamingStatus("");
          // Small delay so the partial message lands in DB before we refetch.
          setTimeout(() => { void refetchMessages(); onFilesUpdated?.(); }, 250);
        } else {
          console.error(error);
          setStreamingMessage("Sorry, I encountered an error responding to that request.");
          setStreamingStatus("");
        }
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        setIsSending(false);
      }
    };

    const handleStop = () => {
      if (abortRef.current && !abortRef.current.signal.aborted) {
        abortRef.current.abort();
      }
    };

    const handleUndoTurn = async (messageId: number) => {
      if (!confirm("Undo the file changes made by this AI response?\n\nA backup is saved first so you can re-apply.")) return;
      setUndoingId(messageId);
      try {
        const res = await fetch(`/api/projects/${projectId}/messages/${messageId}/undo`, { method: "POST" });
        if (!res.ok) {
          const j = await res.json().catch(() => ({} as { error?: string }));
          throw new Error(j.error || `Undo failed (${res.status})`);
        }
        await refetchMessages();
        onFilesUpdated?.();
      } catch (e) {
        alert((e as Error).message);
      } finally {
        setUndoingId(null);
      }
    };

    useImperativeHandle(ref, () => ({
      prefill: (text, opts) => {
        setInput(text);
        requestAnimationFrame(() => {
          textareaRef.current?.focus();
          textareaRef.current?.setSelectionRange(text.length, text.length);
          textareaRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
        });
        if (opts?.autoSend) {
          pendingAutoSendRef.current = true;
          setTimeout(() => {
            if (pendingAutoSendRef.current) {
              pendingAutoSendRef.current = false;
              void handleSend(text);
            }
          }, 50);
        }
      },
    }));

    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    };

    if (conversationsLoading || !conversationId) {
      return (
        <div className="flex h-full items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      );
    }

    const canSend = (input.trim().length > 0 || pendingImages.length > 0) && !isSending;

    return (
      <div className="flex flex-col h-full bg-card">
        <div className="px-4 py-3 border-b border-border flex items-center gap-2 shrink-0 bg-background/50">
          <Sparkles size={16} className="text-primary" />
          <h3 className="font-semibold text-sm">AI Assistant</h3>
          {files.length > 0 && (
            <span className="ml-auto text-[10px] text-muted-foreground font-mono opacity-70">
              {files.length} files in context
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-6" ref={scrollRef}>
          {messages?.length === 0 && !streamingMessage && (
            <div className="flex flex-col items-center justify-center h-full text-center opacity-60 space-y-3">
              <Bot size={32} />
              <p className="text-sm">I have your project's full code in context.</p>
              <div className="text-xs space-y-1.5 mt-2 text-muted-foreground">
                <p>Try asking:</p>
                <p className="italic">"Add a search box to the products page"</p>
                <p className="italic">"Make the design look like this screenshot" + attach image</p>
                <p className="italic">"Fix the PHP errors in the preview logs"</p>
              </div>
            </div>
          )}

          {messages?.map((msg) => {
            const m = msg as typeof msg & { images?: string[]; appliedFiles?: AppliedFile[] };
            return (
              <div key={msg.id} className={`flex gap-3 text-sm ${msg.role === "user" ? "flex-row-reverse" : ""}`}>
                <div
                  className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 ${
                    msg.role === "user" ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground"
                  }`}
                >
                  {msg.role === "user" ? <User size={16} /> : <Bot size={16} />}
                </div>
                <div className={`flex flex-col gap-1.5 max-w-[85%] ${msg.role === "user" ? "items-end" : "items-start"}`}>
                  {msg.role === "user" ? (
                    <>
                      {m.images && m.images.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 justify-end">
                          {m.images.map((src, i) => (
                            <img
                              key={i}
                              src={src}
                              alt={`attachment ${i + 1}`}
                              className="max-h-40 max-w-[180px] rounded-md border border-border object-contain bg-background"
                            />
                          ))}
                        </div>
                      )}
                      {msg.content && (
                        <div className="px-3 py-2 rounded-xl whitespace-pre-wrap bg-primary text-primary-foreground rounded-tr-sm">
                          {msg.content}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="w-full space-y-1.5">
                      {m.appliedFiles && m.appliedFiles.length > 0 && (
                        <AppliedFilesList items={m.appliedFiles} />
                      )}
                      <div className="px-3 py-2 rounded-xl bg-muted rounded-tl-sm w-full overflow-hidden">
                        <ChatMessage
                          content={msg.content}
                          files={files}
                          projectId={projectId}
                          onApplied={onFilesUpdated}
                          autoApplied={(m.appliedFiles ?? []).length > 0}
                        />
                      </div>
                      {m.appliedFiles && m.appliedFiles.length > 0 && (
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-[11px] gap-1.5 text-muted-foreground hover:text-foreground"
                            disabled={undoingId === msg.id}
                            onClick={() => handleUndoTurn(msg.id)}
                            title="Roll back the file changes from this AI response"
                          >
                            {undoingId === msg.id ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <Undo2 size={11} />
                            )}
                            Undo this turn
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {(streamingMessage !== null || isSending) && (
            <div className="flex gap-3 text-sm">
              <div className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 bg-secondary text-secondary-foreground">
                <Bot size={16} />
              </div>
              <div className="flex flex-col gap-1.5 max-w-[85%] items-start w-full">
                {streamingApplied.length > 0 && <AppliedFilesList items={streamingApplied} live />}
                {streamingErrors.length > 0 && (
                  <div className="w-full space-y-1">
                    {streamingErrors.map((e, i) => (
                      <div
                        key={`${e.path}-${i}`}
                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs border bg-destructive/10 border-destructive/30 text-destructive"
                      >
                        <X size={12} />
                        <span className="font-medium uppercase tracking-wide text-[10px]">Failed</span>
                        <span className="font-mono truncate flex-1">{e.path}</span>
                        <span className="opacity-70 truncate max-w-[40%]">{e.error}</span>
                      </div>
                    ))}
                  </div>
                )}
                {streamingStatus && streamingApplied.length === 0 && streamingErrors.length === 0 && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-primary/10 text-primary text-xs border border-primary/20">
                    <Loader2 size={12} className="animate-spin" />
                    <span>{streamingStatus}</span>
                  </div>
                )}
                <div className="px-3 py-2 rounded-xl bg-muted rounded-tl-sm w-full overflow-hidden">
                  {streamingMessage ? (
                    <ChatMessage
                      content={streamingMessage}
                      files={files}
                      projectId={projectId}
                      onApplied={onFilesUpdated}
                      autoApplied={streamingApplied.length > 0}
                    />
                  ) : (
                    <div className="flex gap-1 items-center h-5">
                      <span className="w-1.5 h-1.5 rounded-full bg-foreground/40 animate-bounce" style={{ animationDelay: "0ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-foreground/40 animate-bounce" style={{ animationDelay: "150ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-foreground/40 animate-bounce" style={{ animationDelay: "300ms" }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="p-3 border-t border-border bg-background/50 shrink-0 space-y-2">
          {pendingImages.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingImages.map((src, i) => (
                <div key={i} className="relative group">
                  <img
                    src={src}
                    alt={`pending ${i + 1}`}
                    className="h-16 w-16 object-cover rounded-md border border-border"
                  />
                  <button
                    type="button"
                    onClick={() => removeImage(i)}
                    className="absolute -top-1.5 -right-1.5 bg-background border border-border rounded-full p-0.5 shadow-sm hover:bg-destructive hover:text-destructive-foreground transition"
                    aria-label="Remove image"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {imageError && (
            <p className="text-[11px] text-destructive">{imageError}</p>
          )}
          <div className="relative">
            <Textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="Ask, paste a screenshot, or describe what to build…"
              className="min-h-[44px] max-h-32 resize-none bg-background pr-20 pl-10 py-3 border-border rounded-xl focus-visible:ring-1"
              rows={1}
              disabled={isSending}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                handleAddImages(e.target.files);
                if (e.target) e.target.value = "";
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="absolute left-1.5 bottom-1.5 h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
              onClick={() => fileInputRef.current?.click()}
              disabled={isSending || pendingImages.length >= MAX_IMAGES}
              title="Attach screenshot or image"
            >
              <ImagePlus size={15} />
            </Button>
            {isSending ? (
              <Button
                size="icon"
                variant="destructive"
                className="absolute right-1.5 bottom-1.5 h-8 w-8 rounded-lg"
                onClick={handleStop}
                title="Stop generating"
              >
                <Square size={12} className="fill-current" />
              </Button>
            ) : (
              <Button
                size="icon"
                className="absolute right-1.5 bottom-1.5 h-8 w-8 rounded-lg"
                onClick={() => handleSend()}
                disabled={!canSend}
              >
                <Send size={14} className={canSend ? "opacity-100" : "opacity-50"} />
              </Button>
            )}
          </div>
          <div className="text-[10px] text-muted-foreground text-center">
            Attach screenshots, paste images, or just type. <kbd className="px-1 py-0.5 bg-muted rounded">Enter</kbd> to send.
          </div>
        </div>
      </div>
    );
  }
);

function AppliedFilesList({ items, live }: { items: AppliedFile[]; live?: boolean }) {
  return (
    <div className="w-full space-y-1">
      {items.map((f, i) => (
        <div
          key={`${f.path}-${i}`}
          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs border ${
            f.action === "created"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
              : "bg-blue-500/10 border-blue-500/30 text-blue-700 dark:text-blue-300"
          }`}
        >
          {f.action === "created" ? <Plus size={12} /> : <FileCode size={12} />}
          <span className="font-medium uppercase tracking-wide text-[10px]">
            {f.action}
          </span>
          <span className="font-mono truncate flex-1">{f.path}</span>
          {!live && <Check size={12} className="opacity-70" />}
        </div>
      ))}
      {live && (
        <div className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-muted-foreground">
          <Loader2 size={11} className="animate-spin" />
          Working…
        </div>
      )}
    </div>
  );
}
