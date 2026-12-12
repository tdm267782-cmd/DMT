import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Flag, ImageOff, MessageSquare, Share2, ExternalLink } from 'lucide-react';
import type { Post, ReactionType } from '../types';
import { formatRelativeTime, formatRetentionLabel } from '../lib/identity';
import {
  ensureVoterId,
  fetchUserReaction,
  getReadableErrorMessage,
  togglePostReaction,
} from '../lib/api';
import { CommentSection } from './CommentSection';

interface PostCardProps {
  post: Post;
  voterId: string;
  defaultExpandComments?: boolean;
  onTopicClick?: (topic: string) => void;
  onPostUpdated: (updated: Post) => void;
  onReportTarget: (target: { targetType: 'post' | 'comment'; targetId: string; postId: string }) => void;
}

export function PostCard({
  post,
  voterId,
  defaultExpandComments = false,
  onTopicClick,
  onPostUpdated,
  onReportTarget,
}: PostCardProps) {
  const [userReaction, setUserReaction] = useState<ReactionType | null>(null);
  const [reacting, setReacting] = useState(false);
  const [reactionError, setReactionError] = useState<string | null>(null);
  const [showComments, setShowComments] = useState(defaultExpandComments);
  const [copied, setCopied] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<number, boolean>>({});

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
    <article className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] hover:border-zinc-300 dark:hover:border-[#B91C1C]/40 transition-colors shadow-sm dark:shadow-[0_12px_28px_-16px_rgba(0,0,0,0.85)] overflow-hidden">
      <div className="p-4 sm:p-5 space-y-3.5">
        {/* Header Metadata (Unboxed typography per Zero-Pill rules) */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-[#A1A1AA]">
              <span className="text-sm font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                {post.authorAlias}
              </span>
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
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <Link
              to={`/post/${post.id}`}
              aria-label="Open post page"
              title="Open individual post URL"
              className="p-2 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F5F5F5] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
            >
              <ExternalLink className="w-4 h-4" />
            </Link>
            <button
              type="button"
              onClick={() =>
                onReportTarget({ targetType: 'post', targetId: post.id, postId: post.id })
              }
              aria-label="Report post"
              title="Report post"
              className="p-2 rounded-lg text-zinc-400 hover:text-[#EF4444] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
            >
              <Flag className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Post Content */}
        {post.content && (
          <div className="text-[15px] leading-relaxed text-zinc-800 dark:text-[#F5F5F5] whitespace-pre-wrap break-words">
            {post.content}
          </div>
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
            <button
              type="button"
              onClick={() => handleReaction('like')}
              disabled={reacting}
              aria-pressed={userReaction === 'like'}
              className={`min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                userReaction === 'like'
                  ? 'bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444] border border-[#B91C1C]/40'
                  : 'text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]'
              }`}
            >
              <span aria-hidden="true" className="text-sm leading-none">
                👍
              </span>
              <span className="font-mono-tabular">{post.likesCount}</span>
            </button>

            <button
              type="button"
              onClick={() => handleReaction('dislike')}
              disabled={reacting}
              aria-pressed={userReaction === 'dislike'}
              className={`min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                userReaction === 'dislike'
                  ? 'bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444] border border-[#B91C1C]/40'
                  : 'text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]'
              }`}
            >
              <span aria-hidden="true" className="text-sm leading-none">
                🖕
              </span>
              <span className="font-mono-tabular">{post.dislikesCount}</span>
            </button>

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
          onCommentAdded={() =>
            onPostUpdated({
              ...post,
              commentsCount: post.commentsCount + 1,
              engagementScore:
                post.likesCount * 2 + post.dislikesCount + (post.commentsCount + 1) * 3,
            })
          }
          onReportComment={(commentId) =>
            onReportTarget({ targetType: 'comment', targetId: commentId, postId: post.id })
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
