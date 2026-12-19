import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Download,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  RefreshCw,
  Reply,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { ApiError, driftApi, isSafeDisplayUrl } from "../api";
import type {
  ChannelView,
  MediaView,
  MessageView,
  QueuedMessage,
} from "../types";

interface ChatViewProps {
  communitySlug: string;
  channel: ChannelView;
  messages: MessageView[];
  loading: boolean;
  nextBefore: string | null;
  currentAccountId: string;
  offline: boolean;
  compactMode: boolean;
  queuedMessages: QueuedMessage[];
  onLoadOlder: () => Promise<void>;
  onSendMessage: (
    content: string,
    replyToId: string | null,
    attachmentIds: string[],
  ) => Promise<void>;
  onEditMessage: (messageId: string, content: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onRetryQueued: (nonce: string) => Promise<void>;
  onRemoveQueued: (nonce: string) => void;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AttachmentCard({
  media,
}: {
  media: MediaView;
}) {
  const [url, setUrl] = useState<string | null>(() =>
    isSafeDisplayUrl(media.download_url),
  );
  const [imgFailed, setImgFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const isImage = media.content_type.startsWith("image/");

  async function refreshUrl() {
    setRefreshing(true);
    try {
      const signed = await driftApi.signMedia(media.id);
      const safe = isSafeDisplayUrl(signed.download_url);
      if (safe) {
        setUrl(safe);
        setImgFailed(false);
      }
    } catch {
      // leave existing state
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="mt-2 max-w-sm rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/70 overflow-hidden">
      {isImage && url && !imgFailed ? (
        <img
          src={url}
          alt={media.filename}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="max-h-60 w-full object-cover bg-slate-100 dark:bg-zinc-900"
        />
      ) : (
        <div className="flex items-center gap-3 px-3 py-2.5">
          {isImage ? (
            <ImageIcon className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" aria-hidden="true" />
          ) : (
            <FileText className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-slate-800 dark:text-zinc-200 truncate">
              {media.filename}
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
              {media.content_type} · {formatBytes(media.size_bytes)}
            </p>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-200 dark:border-zinc-800 text-xs text-slate-500 dark:text-zinc-400">
        <span className="truncate">{media.filename}</span>
        <div className="flex items-center gap-2 shrink-0">
          {url && (
            <a
              href={url}
              download={media.filename}
              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Save
            </a>
          )}
          <button
            type="button"
            onClick={refreshUrl}
            disabled={refreshing}
            className="inline-flex items-center gap-1 text-slate-600 dark:text-zinc-300 hover:text-indigo-600 dark:hover:text-indigo-400 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
            title="Refresh download link"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            Renew link
          </button>
        </div>
      </div>
    </div>
  );
}

export function ChatView({
  communitySlug,
  channel,
  messages,
  loading,
  nextBefore,
  currentAccountId,
  offline,
  compactMode,
  queuedMessages,
  onLoadOlder,
  onSendMessage,
  onEditMessage,
  onDeleteMessage,
  onRetryQueued,
  onRemoveQueued,
}: ChatViewProps) {
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<MediaView[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setReplyTo(null);
    setEditingId(null);
    setPendingAttachments([]);
    setError(null);
  }, [channel.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, queuedMessages.length]);

  const byId = new Map(messages.map((m) => [m.id, m]));

  async function submitDraft() {
    const content = draft.trim();
    if (!content || sending) return;
    setError(null);
    setSending(true);
    try {
      await onSendMessage(
        content,
        replyTo?.id ?? null,
        pendingAttachments.map((a) => a.id),
      );
      setDraft("");
      setReplyTo(null);
      setPendingAttachments([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitDraft();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitDraft();
    }
  }

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const uploaded = await driftApi.uploadAttachment(communitySlug, channel.id, file);
      setPendingAttachments((prev) => [...prev, uploaded]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Attachment upload failed.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleOlder() {
    setLoadingOlder(true);
    try {
      await onLoadOlder();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load earlier messages.");
    } finally {
      setLoadingOlder(false);
    }
  }

  async function saveEdit(messageId: string) {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setError(null);
    try {
      await onEditMessage(messageId, trimmed);
      setEditingId(null);
      setEditDraft("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save edit.");
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        className="flex-1 min-h-0 overflow-y-auto drift-scroll px-4 sm:px-6 py-4"
        role="log"
        aria-live="polite"
        aria-label={`Messages in #${channel.name}`}
      >
        {nextBefore && (
          <div className="mb-4 flex justify-center">
            <button
              type="button"
              onClick={handleOlder}
              disabled={loadingOlder || offline}
              className="min-h-[38px] rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3.5 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {loadingOlder ? "Loading..." : "Load earlier messages"}
            </button>
          </div>
        )}

        {loading ? (
          <div className="space-y-4 py-8">
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3 animate-pulse">
                <div className="w-9 h-9 rounded-lg bg-slate-200 dark:bg-zinc-800 shrink-0" />
                <div className="flex-1 space-y-2 pt-0.5">
                  <div className="h-3.5 w-36 rounded bg-slate-200 dark:bg-zinc-800" />
                  <div className="h-3.5 w-3/4 rounded bg-slate-200 dark:bg-zinc-800" />
                </div>
              </div>
            ))}
          </div>
        ) : messages.length === 0 && queuedMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-16 px-4">
            <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-400 dark:text-zinc-500 font-mono text-lg mb-3">
              #
            </div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
              Start the conversation in #{channel.name}
            </h3>
            <p className="mt-1 max-w-sm text-sm text-slate-500 dark:text-zinc-400">
              {channel.topic || "Messages sent here sync instantly to everyone in this channel."}
            </p>
          </div>
        ) : (
          <div className={compactMode ? "space-y-1.5" : "space-y-4"}>
            {messages.map((msg) => {
              const isOwn = msg.author_id === currentAccountId;
              const replied = msg.reply_to_id ? byId.get(msg.reply_to_id) : undefined;
              const initials = msg.author_display_name
                .split(/\s+/)
                .slice(0, 2)
                .map((p) => p[0] ?? "")
                .join("")
                .toUpperCase();

              return (
                <article
                  key={msg.id}
                  className={`group flex gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-100/70 dark:hover:bg-zinc-900/60 transition-colors ${
                    compactMode ? "py-1" : "py-2"
                  }`}
                >
                  {!compactMode && (
                    <div className="w-9 h-9 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-display font-semibold text-xs flex items-center justify-center shrink-0 select-none">
                      {initials || "U"}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    {replied && (
                      <div className="mb-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 truncate">
                        <Reply className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span className="font-medium text-slate-700 dark:text-zinc-300">
                          {replied.author_display_name}
                        </span>
                        <span className="truncate">
                          {replied.deleted ? "Message removed" : replied.content}
                        </span>
                      </div>
                    )}

                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                        <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                          {msg.author_display_name}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400 font-mono">
                          @{msg.author_username}
                        </span>
                        <span className="text-xs text-slate-400 dark:text-zinc-500 tabular-nums">
                          {formatTime(msg.created_at)}
                          {msg.edited_at ? " · edited" : ""}
                        </span>
                      </div>

                      {!msg.deleted && (
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                          {channel.can_send && (
                            <button
                              type="button"
                              onClick={() => setReplyTo(msg)}
                              aria-label="Reply to message"
                              className="p-1.5 rounded text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                            >
                              <Reply className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                          {isOwn && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(msg.id);
                                  setEditDraft(msg.content);
                                }}
                                aria-label="Edit message"
                                className="p-1.5 rounded text-slate-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onDeleteMessage(msg.id)}
                                aria-label="Delete message"
                                className="p-1.5 rounded text-slate-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {editingId === msg.id ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          rows={2}
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          className="w-full rounded-lg border border-indigo-400 dark:border-indigo-500 bg-white dark:bg-zinc-950 px-3 py-2 text-sm text-slate-900 dark:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void saveEdit(msg.id)}
                            className="min-h-[34px] rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 text-xs font-medium text-white whitespace-nowrap"
                          >
                            Save changes
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditDraft("");
                            }}
                            className="min-h-[34px] rounded-md border border-slate-300 dark:border-zinc-700 px-3 text-xs font-medium text-slate-700 dark:text-zinc-300 whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : msg.deleted ? (
                      <p className="mt-0.5 text-sm italic text-slate-400 dark:text-zinc-500">
                        This message was deleted.
                      </p>
                    ) : (
                      <p className="mt-0.5 text-sm leading-relaxed text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-words">
                        {msg.content}
                      </p>
                    )}

                    {!msg.deleted &&
                      msg.attachments.map((att) => (
                        <AttachmentCard key={att.id} media={att} />
                      ))}
                  </div>
                </article>
              );
            })}

            {queuedMessages.map((qm) => (
              <div
                key={qm.client_nonce}
                className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                    Waiting to send · {formatTime(qm.queued_at)}
                    {qm.last_error ? ` · ${qm.last_error}` : ""}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-words">
                    {qm.content}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onRetryQueued(qm.client_nonce)}
                    disabled={offline}
                    className="min-h-[32px] rounded-md border border-amber-300 dark:border-amber-800 px-2.5 text-xs font-medium text-amber-900 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-50 whitespace-nowrap"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveQueued(qm.client_nonce)}
                    aria-label="Remove queued message"
                    className="p-1.5 text-slate-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/80 px-4 sm:px-6 py-3">
        {error && (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-200"
          >
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {replyTo && (
          <div className="mb-2 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-300 bg-slate-100 dark:bg-zinc-800/70 rounded-lg px-3 py-1.5">
            <span className="truncate">
              Replying to <strong>{replyTo.author_display_name}</strong>: {replyTo.content}
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              aria-label="Cancel reply"
              className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-zinc-100"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {pendingAttachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 px-2.5 py-1 text-xs text-slate-700 dark:text-zinc-200"
              >
                <span className="truncate max-w-[180px]">{att.filename}</span>
                <button
                  type="button"
                  onClick={() =>
                    setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                  }
                  aria-label={`Remove ${att.filename}`}
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        {channel.can_send ? (
          <form onSubmit={handleFormSubmit} className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => void handleFileSelect(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading || offline}
              aria-label="Attach file"
              title="Attach file"
              className="min-h-[42px] min-w-[42px] rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-50 flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Paperclip className="w-4 h-4" aria-hidden="true" />
            </button>

            <textarea
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                offline
                  ? `Offline — message will queue for #${channel.name}`
                  : `Message #${channel.name}`
              }
              aria-label={`Message #${channel.name}`}
              className="flex-1 min-h-[42px] max-h-36 resize-y rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2.5 text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            />

            <button
              type="submit"
              disabled={!draft.trim() || sending || uploading}
              aria-label="Send message"
              className="min-h-[42px] rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium px-4 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">{offline ? "Queue" : "Send"}</span>
            </button>
          </form>
        ) : (
          <p className="text-sm text-slate-500 dark:text-zinc-400 py-1.5">
            You can read messages here, but do not have permission to post in #{channel.name}.
          </p>
        )}
      </div>
    </div>
  );
}
