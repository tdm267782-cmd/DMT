import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  ExternalLink,
  Eye,
  Flag,
  ImageOff,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ModerationOverlays, ModerationSettings, Post, ReactionType } from '../types';
import { formatRelativeTime, formatRetentionLabel } from '../lib/identity';
import {
  DEFAULT_MODERATION_SETTINGS,
  deleteOwnPost,
  editOwnPost,
  EMPTY_MODERATION_OVERLAYS,
  ensureVoterId,
  fetchUserReaction,
  getReadableErrorMessage,
  recordPostViewOnServer,
  togglePostReaction,
  validateContentOnServer,
} from '../lib/api';
import {
  computeLegacyBaselineViews,
  formatCompactViews,
  resolveTotalPostViews,
} from '../lib/viewsAndSchedule';
import { CommentSection } from './CommentSection';
import { triggerInteractionWebPush } from '../lib/notifications';
import { HeartLikeButton } from './HeartLikeButton';
import { DislikeFingerButton } from './DislikeFingerButton';
import { RichTextWithLinks } from './RichTextWithLinks';

interface PostCardProps {
  post: Post;
  voterId: string;
  canManage?: boolean;
  defaultExpandComments?: boolean;
  settings?: ModerationSettings;
  moderationOverlays?: ModerationOverlays;
  onTopicClick?: (topic: string) => void;
  onPostUpdated: (updated: Post) => void;
  onPostDeleted?: (postId: string) => void;
  onReportTarget: (target: {
    targetType: 'post' | 'comment';
    targetId: string;
    postId: string;
    targetSnapshot?: string;
    targetAuthorAlias?: string;
  }) => void;
}

export function PostCard({
  post,
  voterId,
  canManage = false,
  defaultExpandComments = false,
  settings = DEFAULT_MODERATION_SETTINGS,
  moderationOverlays = EMPTY_MODERATION_OVERLAYS,
  onTopicClick,
  onPostUpdated,
  onPostDeleted,
  onReportTarget,
}: PostCardProps) {
  const [userReaction, setUserReaction] = useState<ReactionType | null>(null);
  const [reacting, setReacting] = useState(false);
  const [reactionError, setReactionError] = useState<string | null>(null);
  const [showComments, setShowComments] = useState(defaultExpandComments);
  const [copied, setCopied] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<number, boolean>>({});

  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(post.content);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [manageError, setManageError] = useState<string | null>(null);
  const [localViewsOverride, setLocalViewsOverride] = useState<number | null>(null);

  const articleRef = useRef<HTMLElement | null>(null);
  const postRef = useRef(post);
  postRef.current = post;
  const onPostUpdatedRef = useRef(onPostUpdated);
  onPostUpdatedRef.current = onPostUpdated;
  const viewRecordedForIdRef = useRef<string | null>(null);

  const baseViews = post.viewsCount ?? computeLegacyBaselineViews(post);
  const displayViews = Math.max(baseViews, localViewsOverride ?? 0) + (post.fakeViewsOffset || 0);
  const displayLikes = Math.max(0, post.likesCount + (post.fakeLikesOffset || 0));
  const displayDislikes = Math.max(0, post.dislikesCount + (post.fakeDislikesOffset || 0));
  const showViewsCounter = settings.enableViews !== false && !post.viewsHidden;

  useEffect(() => {
    setEditText(post.content);
  }, [post.content]);

  useEffect(() => {
    setLocalViewsOverride(null);
  }, [post.id]);

  useEffect(() => {
    const el = articleRef.current;
    if (!el || viewRecordedForIdRef.current === post.id) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const triggerView = () => {
      if (cancelled || viewRecordedForIdRef.current === post.id) return;
      viewRecordedForIdRef.current = post.id;
      void recordPostViewOnServer(post.id).then((res) => {
        if (cancelled || !res) return;
        const latestPost = postRef.current;
        if (latestPost.id !== post.id) return;
        const resolved = resolveTotalPostViews(latestPost, res.trackedViews);
        const optimisticMin =
          (latestPost.viewsCount ?? computeLegacyBaselineViews(latestPost)) + (res.recorded ? 1 : 0);
        const nextViews = Math.max(resolved, optimisticMin);
        setLocalViewsOverride(nextViews);
        if (nextViews !== latestPost.viewsCount) {
          onPostUpdatedRef.current({
            ...latestPost,
            viewsCount: nextViews,
          });
        }
      });
    };

    if (typeof IntersectionObserver === 'undefined') {
      timer = setTimeout(triggerView, 350);
      return () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting) {
          if (!timer) {
            timer = setTimeout(() => {
              timer = null;
              triggerView();
              observer.disconnect();
            }, 350);
          }
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: 0.45 }
    );

    observer.observe(el);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, [post.id]);

  useEffect(() => {
    if (!voterId) return;
    let active = true;
    fetchUserReaction(post.id, voterId)
      .then((res) => {
        if (active) setUserReaction(res);
      })
      .catch(() => {
        // Silent fallback if reaction check fails
      });
    return () => {
      active = false;
    };
  }, [post.id, voterId]);

  async function handleReaction(type: ReactionType) {
    if (reacting) return;
    if (!settings.enableNewVisitorInteractions) {
      setReactionError('Visitor interactions are temporarily paused by the administrator.');
      return;
    }
    if (type === 'like' && !settings.enableLikes) {
      setReactionError('Likes are currently disabled by the administrator.');
      return;
    }
    if (type === 'dislike' && !settings.enableDislikes) {
      setReactionError('Dislikes are currently disabled by the administrator.');
      return;
    }

    setReacting(true);
    setReactionError(null);

    try {
      const activeVoterId = voterId || (await ensureVoterId());
      const res = await togglePostReaction({
        postId: post.id,
        voterId: activeVoterId,
        currentReaction: userReaction,
        clickedReaction: type,
      });

      setUserReaction(res.nextReaction);
      if (res.likesDelta > 0 && settings.enableNotifications) {
        void triggerInteractionWebPush({ postId: post.id, kind: 'like' });
      }
      const nextLikes = Math.max(0, post.likesCount + res.likesDelta);
      const nextDislikes = Math.max(0, post.dislikesCount + res.dislikesDelta);
      onPostUpdated({
        ...post,
        likesCount: nextLikes,
        dislikesCount: nextDislikes,
        engagementScore: nextLikes * 2 + nextDislikes + post.commentsCount * 3,
      });
    } catch (err) {
      setReactionError(getReadableErrorMessage(err, 'Unable to save reaction.'));
    } finally {
      setReacting(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (savingEdit) return;
    setManageError(null);

    const trimmed = editText.trim();
    if (post.images.length === 0 && !trimmed) {
      setManageError('Text-only posts cannot be empty.');
      return;
    }

    setSavingEdit(true);
    try {
      const validated = await validateContentOnServer({
        kind: 'post',
        content: trimmed,
        images: post.images,
        maxLength: 2000,
        isEdit: true,
      });

      const updated = await editOwnPost({
        post,
        nextContent: validated.sanitized,
        nextTopics: validated.topics,
      });
      onPostUpdated(updated);
      setIsEditing(false);
    } catch (err) {
      setManageError(getReadableErrorMessage(err, 'Unable to update post.'));
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleConfirmDelete() {
    if (deleting) return;
    setDeleting(true);
    setManageError(null);
    try {
      await deleteOwnPost(post);
      onPostDeleted?.(post.id);
    } catch (err) {
      setManageError(getReadableErrorMessage(err, 'Unable to delete post.'));
      setDeleting(false);
    }
  }

  async function handleShare() {
    const shareUrl = `${window.location.origin}/post/${post.id}`;
    try {
      if (navigator.share) {
        await navigator.share({
          title: `Dark Monastalks — ${post.authorAlias}`,
          url: shareUrl,
        });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      try {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // ignore clipboard denial
      }
    }
  }

  return (
    <article
      ref={articleRef}
      className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] hover:border-zinc-300 dark:hover:border-[#B91C1C]/40 transition-colors shadow-sm dark:shadow-[0_12px_28px_-16px_rgba(0,0,0,0.85)] overflow-hidden"
    >
      <div className="p-4 sm:p-5 space-y-3.5">
        {/* Header Metadata */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-[#A1A1AA]">
              <span className="text-sm font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                {post.authorAlias}
              </span>
              {post.isPinned && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  <Pin className="w-3 h-3" />
                  Pinned
                </span>
              )}
              {post.isFeatured && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-purple-600 dark:text-purple-400">
                  <Sparkles className="w-3 h-3" />
                  Featured
                </span>
              )}
              <span aria-hidden="true">·</span>
              <time
                dateTime={post.createdAt.toISOString()}
                className="font-mono-tabular whitespace-nowrap"
              >
                {formatRelativeTime(post.createdAt)}
              </time>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular whitespace-nowrap">
                {formatRetentionLabel(post.expiresAt, post.hasExpiry)}
              </span>
              {post.isEdited && !post.content && (
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500 whitespace-nowrap">
                  (edited)
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canManage && !confirmingDelete && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing((v) => !v);
                    setEditText(post.content);
                    setManageError(null);
                  }}
                  aria-label="Edit post"
                  title="Edit post"
                  className="p-2 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F5F5F5] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmingDelete(true);
                    setIsEditing(false);
                    setManageError(null);
                  }}
                  aria-label="Delete post"
                  title="Delete post"
                  className="p-2 rounded-lg text-zinc-400 hover:text-[#EF4444] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
            <Link
              to={`/post/${post.id}`}
              aria-label="Open post page"
              title="Open individual post URL"
              className="p-2 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F5F5F5] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
            >
              <ExternalLink className="w-4 h-4" />
            </Link>
            {settings.enableReporting && (
              <button
                type="button"
                onClick={() =>
                  onReportTarget({
                    targetType: 'post',
                    targetId: post.id,
                    postId: post.id,
                    targetSnapshot: post.content || '[Photo post]',
                    targetAuthorAlias: post.authorAlias,
                  })
                }
                aria-label="Report post"
                title="Report post"
                className="p-2 rounded-lg text-zinc-400 hover:text-[#EF4444] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
              >
                <Flag className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Delete Confirmation */}
        {confirmingDelete && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 px-3.5 py-2.5 text-xs">
            <span className="font-medium text-red-700 dark:text-red-300">
              Delete this post permanently?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleting}
                className="px-2.5 py-1 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold disabled:opacity-50"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirm Delete
              </button>
            </div>
          </div>
        )}

        {/* Inline Edit Form or Post Content */}
        {isEditing ? (
          <form onSubmit={handleSaveEdit} className="space-y-2.5">
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              rows={3}
              maxLength={2000}
              disabled={savingEdit}
              placeholder={post.images.length > 0 ? 'Optional caption...' : 'Edit your post...'}
              className="w-full resize-y min-h-[80px] rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 py-2.5 text-sm text-zinc-900 dark:text-[#F5F5F5] focus:outline-none focus:border-[#B91C1C]"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsEditing(false);
                  setEditText(post.content);
                  setManageError(null);
                }}
                disabled={savingEdit}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || (post.images.length === 0 && !editText.trim())}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold disabled:opacity-50"
              >
                {savingEdit ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                Save Changes
              </button>
            </div>
          </form>
        ) : (
          post.content && (
            <div className="text-[15px] leading-relaxed text-zinc-800 dark:text-[#F5F5F5] whitespace-pre-wrap break-words">
              <RichTextWithLinks text={post.content} />
              {post.isEdited && (
                <span className="ml-1.5 text-[11px] font-normal text-zinc-400 dark:text-zinc-500">
                  (edited)
                </span>
              )}
            </div>
          )
        )}

        {manageError && (
          <p className="text-xs text-red-600 dark:text-red-400" role="alert">
            {manageError}
          </p>
        )}

        {/* Topic Links */}
        {post.topics.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {post.topics.map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => onTopicClick?.(topic)}
                className="font-medium text-[#B91C1C] dark:text-[#EF4444] hover:underline whitespace-nowrap"
              >
                #{topic}
              </button>
            ))}
          </div>
        )}

        {/* Image Gallery (1–3 images) */}
        {post.images.length > 0 && (
          <div
            className={`grid gap-2 ${
              post.images.length === 1
                ? 'grid-cols-1'
                : post.images.length === 2
                  ? 'grid-cols-2'
                  : 'grid-cols-2 sm:grid-cols-3'
            }`}
          >
            {post.images.map((url, idx) => (
              <button
                key={`${post.id}-img-${idx}`}
                type="button"
                onClick={() => !brokenImages[idx] && setLightboxUrl(url)}
                className={`relative rounded-xl overflow-hidden bg-zinc-100 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.06] ${
                  post.images.length === 1 ? 'max-h-[440px] aspect-video' : 'aspect-square'
                } group`}
              >
                {brokenImages[idx] ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-zinc-400 p-4">
                    <ImageOff className="w-5 h-5" />
                    <span className="text-xs">Image unavailable</span>
                  </div>
                ) : (
                  <img
                    src={url}
                    alt={`Attachment ${idx + 1} by ${post.authorAlias}`}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    onError={() => setBrokenImages((prev) => ({ ...prev, [idx]: true }))}
                    className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                  />
                )}
              </button>
            ))}
          </div>
        )}

        {reactionError && (
          <p className="text-xs text-red-600 dark:text-red-400" role="alert">
            {reactionError}
          </p>
        )}

        {/* Social Interactions Bar */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-100 dark:border-white/[0.06]">
          <div className="flex items-center gap-1 sm:gap-2">
            {showViewsCounter && (
              <div
                className="min-h-[44px] sm:min-h-[38px] px-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-[#A1A1AA] select-none whitespace-nowrap shrink-0"
                title={`${displayViews.toLocaleString()} unique view${displayViews === 1 ? '' : 's'}`}
                aria-label={`${displayViews} view${displayViews === 1 ? '' : 's'}`}
              >
                <Eye className="w-4 h-4 shrink-0" />
                <span className="font-mono-tabular">{formatCompactViews(displayViews)}</span>
              </div>
            )}

            {settings.enableLikes && (
              <HeartLikeButton
                isLiked={userReaction === 'like'}
                count={displayLikes}
                disabled={reacting || !settings.enableNewVisitorInteractions}
                onClick={() => handleReaction('like')}
              />
            )}

            {settings.enableDislikes && (
              <DislikeFingerButton
                isDisliked={userReaction === 'dislike'}
                count={displayDislikes}
                disabled={reacting || !settings.enableNewVisitorInteractions}
                onTriggerDislike={() => handleReaction('dislike')}
              />
            )}

            <button
              type="button"
              onClick={() => setShowComments((v) => !v)}
              aria-expanded={showComments}
              className={`min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                showComments
                  ? 'bg-zinc-100 dark:bg-[#202020] text-zinc-900 dark:text-[#F5F5F5]'
                  : 'text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span className="font-mono-tabular">{post.commentsCount}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleShare}
            className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020] hover:text-zinc-900 dark:hover:text-[#F5F5F5] transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4 text-[#EF4444]" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4" />
                <span>Share</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showComments && (
        <CommentSection
          postId={post.id}
          postExpiresAt={post.expiresAt}
          settings={settings}
          moderationOverlays={moderationOverlays}
          onCommentAdded={() =>
            onPostUpdated({
              ...post,
              commentsCount: post.commentsCount + 1,
              engagementScore:
                post.likesCount * 2 + post.dislikesCount + (post.commentsCount + 1) * 3,
            })
          }
          onReportComment={(comment) =>
            onReportTarget({
              targetType: 'comment',
              targetId: comment.id,
              postId: post.id,
              targetSnapshot: comment.content,
              targetAuthorAlias: comment.authorAlias,
            })
          }
        />
      )}

      {/* Lightbox Modal */}
      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <img
            src={lightboxUrl}
            alt="Full-size post media"
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[90vh] object-contain rounded-xl shadow-2xl"
          />
        </div>
      )}
    </article>
  );
}
