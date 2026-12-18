import { useEffect, useMemo, useState } from 'react';
import { CornerDownRight, Flag, Loader2, Send } from 'lucide-react';
import type { CommentItem, ModerationOverlays, ModerationSettings } from '../types';
import { formatRelativeTime, generateAnonymousAlias } from '../lib/identity';
import {
  applyModerationOverlaysToComments,
  createComment,
  DEFAULT_MODERATION_SETTINGS,
  EMPTY_MODERATION_OVERLAYS,
  fetchPostComments,
  getReadableErrorMessage,
  validateContentOnServer,
} from '../lib/api';
import { RichTextWithLinks } from './RichTextWithLinks';
import { triggerInteractionWebPush } from '../lib/notifications';

interface CommentSectionProps {
  postId: string;
  postExpiresAt: Date | null;
  settings?: ModerationSettings;
  moderationOverlays?: ModerationOverlays;
  onCommentAdded: () => void;
  onReportComment: (comment: { id: string; content: string; authorAlias: string }) => void;
}

function renderMentionAwareText(text: string) {
  const match = text.match(/^(@[^\n]{1,42}?)(\s+|$)([\s\S]*)$/);
  if (!match) {
    return <RichTextWithLinks text={text} />;
  }
  return (
    <>
      <span className="font-semibold text-[#B91C1C] dark:text-[#EF4444]">{match[1]}</span>
      {match[2]}
      {match[3] ? <RichTextWithLinks text={match[3]} /> : null}
    </>
  );
}

export function CommentSection({
  postId,
  postExpiresAt,
  settings = DEFAULT_MODERATION_SETTINGS,
  moderationOverlays = EMPTY_MODERATION_OVERLAYS,
  onCommentAdded,
  onReportComment,
}: CommentSectionProps) {
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [commentText, setCommentText] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);

  const canComment = settings.enableComments && settings.enableNewVisitorInteractions;
  const canReply = canComment && settings.enableReplies;

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchPostComments(postId)
      .then((rows) => {
        if (active) setComments(rows);
      })
      .catch(() => {
        if (active) setError('Unable to load comments.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [postId]);

  const { topLevel, repliesByParent } = useMemo(() => {
    const moderated = applyModerationOverlaysToComments(comments, moderationOverlays);
    const top: CommentItem[] = [];
    const map = new Map<string, CommentItem[]>();
    for (const c of moderated) {
      if (!c.parentCommentId) {
        top.push(c);
      } else {
        const list = map.get(c.parentCommentId) || [];
        list.push(c);
        map.set(c.parentCommentId, list);
      }
    }
    return { topLevel: top, repliesByParent: map };
  }, [comments, moderationOverlays]);

  function openMentionReply(parentCommentId: string, targetAlias: string) {
    const mention = `@${targetAlias.trim() || 'Anonymous'} `;
    if (replyingTo === parentCommentId && replyText.startsWith(mention)) {
      setReplyingTo(null);
      setReplyText('');
      return;
    }
    setReplyingTo(parentCommentId);
    setReplyText(mention);
  }

  async function handleSubmit(e: React.FormEvent, parentCommentId: string) {
    e.preventDefault();
    const isReply = Boolean(parentCommentId);
    if (!canComment) {
      setError('Comments are currently paused by the administrator.');
      return;
    }
    if (isReply && !canReply) {
      setError('Replies are currently paused by the administrator.');
      return;
    }

    const raw = isReply ? replyText : commentText;
    if (!raw.trim() || submitting) return;

    const remainingSec = Math.ceil((cooldownUntil - Date.now()) / 1000);
    if (remainingSec > 0) {
      setError(`Please wait ${remainingSec}s before posting another comment.`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const resolvedName = authorName.trim().slice(0, 36) || 'Anonymous';
      const validated = await validateContentOnServer({
        kind: 'comment',
        content: raw,
        authorAlias: resolvedName,
        maxLength: 1000,
        isReply,
      });

      const created = await createComment({
        postId,
        parentCommentId,
        authorAlias: resolvedName,
        content: validated.sanitized,
        postExpiresAt,
      });

      setComments((prev) => [...prev, created]);
      setCooldownUntil(Date.now() + 8_000);
      if (parentCommentId) {
        setReplyText('');
        setReplyingTo(null);
      } else {
        setCommentText('');
      }
      if (settings.enableNotifications) {
        void triggerInteractionWebPush({ postId, kind: 'comment' });
      }
      onCommentAdded();
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Unable to post comment.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="border-t border-zinc-200 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#111111] px-4 sm:px-5 py-4 space-y-4">
      {canComment ? (
        <form onSubmit={(e) => handleSubmit(e, '')} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA]">
            <div className="flex items-center gap-2 min-w-0">
              <span>Commenting as</span>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="Anonymous"
                maxLength={36}
                disabled={submitting}
                className="w-36 sm:w-44 h-7 rounded-lg bg-white dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-2 text-xs font-medium text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-500 dark:placeholder:text-zinc-400 focus:outline-none focus:border-[#B91C1C]"
              />
              <button
                type="button"
                onClick={() => setAuthorName(generateAnonymousAlias())}
                disabled={submitting}
                className="text-[11px] text-zinc-500 hover:text-[#B91C1C] dark:hover:text-[#EF4444] whitespace-nowrap"
              >
                Random
              </button>
            </div>
            <span className="font-mono-tabular">{commentText.length}/1000</span>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              maxLength={1000}
              placeholder="Add an anonymous comment..."
              disabled={submitting}
              className="flex-1 min-w-0 min-h-[42px] rounded-xl bg-white dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-400 focus:outline-none focus:border-[#B91C1C]"
            />
            <button
              type="submit"
              disabled={submitting || !commentText.trim()}
              aria-label="Send comment"
              className="min-h-[42px] px-4 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              {submitting && !replyingTo ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">Comment</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-xl bg-zinc-100 dark:bg-[#191919] border border-zinc-200 dark:border-white/[0.06] px-3.5 py-2.5 text-xs text-zinc-500 dark:text-[#A1A1AA]">
          New comments are currently paused by the administrator.
        </div>
      )}

      {error && (
        <p className="text-xs text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="space-y-2.5 py-2">
          <div className="h-10 rounded-lg bg-zinc-200/70 dark:bg-[#202020] animate-pulse" />
          <div className="h-10 rounded-lg bg-zinc-200/70 dark:bg-[#202020] animate-pulse w-5/6" />
        </div>
      ) : topLevel.length === 0 ? (
        <p className="text-xs text-zinc-500 dark:text-[#A1A1AA] py-1">
          No comments yet.{canComment ? ' Start the thread below.' : ''}
        </p>
      ) : (
        <div className="space-y-3">
          {topLevel.map((comment) => {
            const replies = repliesByParent.get(comment.id) || [];
            return (
              <div key={comment.id} className="space-y-2">
                <div className="rounded-xl bg-white dark:bg-[#181818] border border-zinc-200/80 dark:border-white/[0.06] px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA] min-w-0">
                      <span className="font-semibold text-zinc-900 dark:text-[#F5F5F5] truncate">
                        {comment.authorAlias}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular whitespace-nowrap">
                        {formatRelativeTime(comment.createdAt)}
                      </span>
                    </div>
                    {!comment.isRemoved && (
                      <div className="flex items-center gap-1 shrink-0">
                        {canReply && (
                          <button
                            type="button"
                            onClick={() => openMentionReply(comment.id, comment.authorAlias)}
                            className="text-xs font-medium text-zinc-500 dark:text-[#A1A1AA] hover:text-[#B91C1C] dark:hover:text-[#EF4444] px-2 py-1 rounded-md transition-colors whitespace-nowrap"
                          >
                            Reply
                          </button>
                        )}
                        {settings.enableReporting && (
                          <button
                            type="button"
                            onClick={() =>
                              onReportComment({
                                id: comment.id,
                                content: comment.content,
                                authorAlias: comment.authorAlias,
                              })
                            }
                            aria-label="Report comment"
                            className="p-1.5 text-zinc-400 hover:text-[#EF4444] rounded-md transition-colors"
                          >
                            <Flag className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <p
                    className={`text-sm leading-relaxed break-words ${
                      comment.isRemoved
                        ? 'italic text-zinc-400 dark:text-zinc-500'
                        : 'text-zinc-800 dark:text-zinc-200'
                    }`}
                  >
                    {comment.isRemoved
                      ? comment.content
                      : renderMentionAwareText(comment.content)}
                  </p>
                </div>

                {replyingTo === comment.id && canReply && (
                  <form
                    onSubmit={(e) => handleSubmit(e, comment.id)}
                    className="ml-5 sm:ml-7 flex gap-2 items-center"
                  >
                    <CornerDownRight className="w-4 h-4 text-zinc-400 shrink-0" />
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      maxLength={1000}
                      placeholder={`Reply to ${comment.authorAlias}...`}
                      autoFocus
                      className="flex-1 min-w-0 min-h-[38px] rounded-lg bg-white dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-xs text-zinc-900 dark:text-[#F5F5F5] focus:outline-none focus:border-[#B91C1C]"
                    />
                    <button
                      type="submit"
                      disabled={submitting || !replyText.trim()}
                      className="min-h-[38px] px-3 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      Reply
                    </button>
                  </form>
                )}

                {replies.length > 0 && (
                  <div className="ml-4 sm:ml-6 pl-3 border-l border-zinc-300 dark:border-white/10 space-y-2">
                    {replies.map((reply) => (
                      <div
                        key={reply.id}
                        className="rounded-xl bg-white dark:bg-[#161616] border border-zinc-200/70 dark:border-white/[0.05] px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA] min-w-0">
                            <span className="font-semibold text-zinc-900 dark:text-[#F5F5F5] truncate">
                              {reply.authorAlias}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular whitespace-nowrap">
                              {formatRelativeTime(reply.createdAt)}
                            </span>
                          </div>
                          {!reply.isRemoved && (
                            <div className="flex items-center gap-1 shrink-0">
                              {canReply && (
                                <button
                                  type="button"
                                  onClick={() => openMentionReply(comment.id, reply.authorAlias)}
                                  className="text-[11px] font-medium text-zinc-500 dark:text-[#A1A1AA] hover:text-[#B91C1C] dark:hover:text-[#EF4444] px-1.5 py-0.5 rounded transition-colors whitespace-nowrap"
                                >
                                  Reply
                                </button>
                              )}
                              {settings.enableReporting && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onReportComment({
                                      id: reply.id,
                                      content: reply.content,
                                      authorAlias: reply.authorAlias,
                                    })
                                  }
                                  aria-label="Report reply"
                                  className="p-1 text-zinc-400 hover:text-[#EF4444] rounded-md transition-colors"
                                >
                                  <Flag className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <p
                          className={`text-xs sm:text-sm leading-relaxed break-words ${
                            reply.isRemoved
                              ? 'italic text-zinc-400 dark:text-zinc-500'
                              : 'text-zinc-800 dark:text-zinc-200'
                          }`}
                        >
                          {reply.isRemoved
                            ? reply.content
                            : renderMentionAwareText(reply.content)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
