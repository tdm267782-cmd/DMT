import { useMemo, useState } from 'react';
import {
  CheckSquare,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  fetchAdminPostComments,
  moderateAdminComment,
  moderateAdminPosts,
  type AdminCommentRecord,
  type AdminPostRecord,
} from '../../lib/adminApi';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  type ConfirmDialogState,
} from './AdminShared';

type PostFilter = 'all' | 'text' | 'image' | 'hidden' | 'pinned' | 'featured' | 'expired';
type PostSort = 'newest' | 'oldest' | 'popular';

export function AdminPostsManager({
  posts,
  loading,
  onReload,
  onToast,
  onConfirm,
}: {
  posts: AdminPostRecord[];
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<PostFilter>('all');
  const [sort, setSort] = useState<PostSort>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [inspectedPost, setInspectedPost] = useState<AdminPostRecord | null>(null);
  const [inspectedComments, setInspectedComments] = useState<AdminCommentRecord[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const filteredPosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = posts.filter((p) => {
      if (filter === 'text' && p.postType !== 'text') return false;
      if (filter === 'image' && p.images.length === 0) return false;
      if (filter === 'hidden' && !p.isHidden) return false;
      if (filter === 'pinned' && !p.isPinned) return false;
      if (filter === 'featured' && !p.isFeatured) return false;
      if (filter === 'expired' && !p.isExpired) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.authorAlias.toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.topics.some((t) => t.toLowerCase().includes(q))
      );
    });

    rows.sort((a, b) => {
      if (sort === 'oldest') return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (sort === 'popular') return b.engagementScore - a.engagementScore;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    return rows;
  }, [posts, search, filter, sort]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    if (filteredPosts.every((p) => selectedIds.has(p.id)) && filteredPosts.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredPosts.map((p) => p.id)));
    }
  }

  async function runSingleAction(
    post: AdminPostRecord,
    action: 'hide' | 'restore' | 'pin' | 'unpin' | 'feature' | 'unfeature' | 'edit' | 'delete',
    editedContent?: string
  ) {
    setBusyAction(`${post.id}:${action}`);
    try {
      const res = await moderateAdminPosts({
        postId: post.id,
        action,
        editedContent,
      });
      onToast(
        'success',
        action === 'delete'
          ? `Post deleted permanently (${res.imagesDeleted} image(s) cleaned).`
          : `Post updated (${action}).`
      );
      if (action === 'edit') setEditingPostId(null);
      if (action === 'delete' && inspectedPost?.id === post.id) setInspectedPost(null);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function runBulkAction(
    action: 'hide' | 'restore' | 'pin' | 'unpin' | 'feature' | 'unfeature' | 'delete'
  ) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;

    const execute = async () => {
      setBusyAction(`bulk:${action}`);
      try {
        const res = await moderateAdminPosts({ postIds: ids, action });
        onToast(
          'success',
          `${res.updatedCount} post(s) updated (${action}).${
            res.imagesDeleted > 0 ? ` ${res.imagesDeleted} image(s) removed.` : ''
          }`
        );
        setSelectedIds(new Set());
        await onReload();
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : 'Bulk action failed.');
      } finally {
        setBusyAction(null);
      }
    };

    if (action === 'delete' || action === 'hide') {
      onConfirm({
        title: `${action === 'delete' ? 'Delete' : 'Hide'} ${ids.length} selected post(s)?`,
        description:
          action === 'delete'
            ? 'This permanently removes the selected posts, their comments/reactions, and any attached Supabase images. This cannot be undone.'
            : 'Hidden posts are removed from the public feed until restored.',
        confirmLabel: action === 'delete' ? 'Delete Permanently' : 'Hide Posts',
        tone: action === 'delete' ? 'danger' : 'primary',
        onConfirm: execute,
      });
    } else {
      await execute();
    }
  }

  async function openPostInspector(post: AdminPostRecord) {
    setInspectedPost(post);
    setLoadingComments(true);
    try {
      const res = await fetchAdminPostComments(post.id);
      setInspectedComments(res.comments);
    } catch (err) {
      setInspectedComments([]);
      onToast('error', err instanceof Error ? err.message : 'Unable to load post comments.');
    } finally {
      setLoadingComments(false);
    }
  }

  async function handleInspectorCommentAction(
    comment: AdminCommentRecord,
    action: 'hide' | 'restore' | 'delete'
  ) {
    try {
      await moderateAdminComment({
        commentId: comment.id,
        postId: comment.postId,
        parentCommentId: comment.parentCommentId,
        action,
      });
      onToast('success', `Comment ${action} applied.`);
      if (inspectedPost) {
        const res = await fetchAdminPostComments(inspectedPost.id);
        setInspectedComments(res.comments);
      }
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Comment moderation failed.');
    }
  }

  if (loading && posts.length === 0) {
    return <AdminSkeletonBlock rows={7} />;
  }

  return (
    <div className="space-y-4">
      {/* Search & Filters */}
      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3.5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search post content, author alias, ID, or #topic..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <select
          aria-label="Filter posts"
          value={filter}
          onChange={(e) => setFilter(e.target.value as PostFilter)}
          className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
        >
          <option value="all">All Posts ({posts.length})</option>
          <option value="text">Text Only</option>
          <option value="image">Image Posts</option>
          <option value="hidden">Hidden</option>
          <option value="pinned">Pinned</option>
          <option value="featured">Featured</option>
          <option value="expired">Expired (30d)</option>
        </select>

        <select
          aria-label="Sort posts"
          value={sort}
          onChange={(e) => setSort(e.target.value as PostSort)}
          className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
        >
          <option value="newest">Sort: Newest</option>
          <option value="oldest">Sort: Oldest</option>
          <option value="popular">Sort: Most Popular</option>
        </select>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="rounded-xl bg-blue-500/10 border border-blue-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-blue-200 font-mono-tabular">
            {selectedIds.size} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['hide', 'restore', 'pin', 'unpin', 'feature', 'delete'] as const).map((action) => (
              <button
                key={action}
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction(action)}
                className={`px-2.5 py-1.5 rounded-lg font-semibold capitalize transition-colors disabled:opacity-50 ${
                  action === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-[#0F172A] border border-white/10 hover:border-blue-400 text-slate-200'
                }`}
              >
                {action}
              </button>
            ))}
          </div>
        </div>
      )}

      {filteredPosts.length === 0 ? (
        <AdminEmptyState
          title="No matching posts"
          description="Try clearing your search input or switching the post filter."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.06] text-[11px] text-slate-400">
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              className="inline-flex items-center gap-1.5 hover:text-white"
            >
              {filteredPosts.every((p) => selectedIds.has(p.id)) ? (
                <CheckSquare className="w-3.5 h-3.5 text-blue-400" />
              ) : (
                <Square className="w-3.5 h-3.5" />
              )}
              <span>Select all shown ({filteredPosts.length})</span>
            </button>
            <span>Text posts stay permanently · Image posts expire after 30 days</span>
          </div>

          <div className="divide-y divide-white/[0.06]">
            {filteredPosts.map((post) => {
              const isSelected = selectedIds.has(post.id);
              const isEditingThis = editingPostId === post.id;
              return (
                <div key={post.id} className="p-4 space-y-2.5 hover:bg-white/[0.02] transition-colors">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => toggleSelect(post.id)}
                        aria-label={`Select post ${post.id}`}
                        className="mt-0.5 text-slate-400 hover:text-blue-400 shrink-0"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-4 h-4 text-blue-400" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-slate-100">{post.authorAlias}</span>
                          <span className="font-mono-tabular text-[11px] text-slate-500">
                            {post.id.slice(0, 10)}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {post.images.length > 0 ? `${post.images.length} img` : 'text-only'}
                          </span>
                          {post.isPinned && (
                            <span className="text-[10px] font-semibold uppercase text-blue-400">
                              Pinned
                            </span>
                          )}
                          {post.isFeatured && (
                            <span className="text-[10px] font-semibold uppercase text-purple-400">
                              Featured
                            </span>
                          )}
                          {post.isHidden && (
                            <span className="text-[10px] font-semibold uppercase text-amber-400">
                              Hidden
                            </span>
                          )}
                          {post.isExpired && (
                            <span className="text-[10px] font-semibold uppercase text-rose-400">
                              Expired
                            </span>
                          )}
                          {post.reportCount > 0 && (
                            <span className="text-[10px] font-semibold uppercase text-rose-400 font-mono-tabular">
                              {post.reportCount} report(s)
                            </span>
                          )}
                        </div>

                        {isEditingThis ? (
                          <div className="space-y-2 pt-1">
                            <textarea
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              rows={3}
                              className="w-full rounded-lg bg-[#090D16] border border-white/15 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={Boolean(busyAction)}
                                onClick={() => void runSingleAction(post, 'edit', editDraft)}
                                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                              >
                                Save Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingPostId(null)}
                                className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-slate-300 text-xs"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-300 leading-relaxed line-clamp-2 break-words">
                            {post.content || `[${post.images.length} photo post without caption]`}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-tabular text-slate-400 pt-0.5">
                          <span>Created: {formatAdminDate(post.createdAt)}</span>
                          <span>
                            Expires: {post.hasExpiry ? formatAdminDate(post.expiresAt) : 'Permanent'}
                          </span>
                          <span>
                            {post.likesCount} likes · {post.dislikesCount} dislikes ·{' '}
                            {post.commentsCount} comments
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void openPostInspector(post)}
                        className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 inline-flex items-center gap-1"
                        title="Inspect post details and comments"
                      >
                        <MessageSquare className="w-3.5 h-3.5 text-blue-400" />
                        <span>Details</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingPostId(isEditingThis ? null : post.id);
                          setEditDraft(post.content);
                        }}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                        title="Edit post content"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => void runSingleAction(post, post.isHidden ? 'restore' : 'hide')}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                        title={post.isHidden ? 'Restore post' : 'Hide post'}
                      >
                        {post.isHidden ? (
                          <Eye className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => void runSingleAction(post, post.isPinned ? 'unpin' : 'pin')}
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                        title={post.isPinned ? 'Unpin post' : 'Pin post'}
                      >
                        {post.isPinned ? (
                          <PinOff className="w-3.5 h-3.5 text-blue-400" />
                        ) : (
                          <Pin className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() =>
                          void runSingleAction(post, post.isFeatured ? 'unfeature' : 'feature')
                        }
                        className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                        title={post.isFeatured ? 'Remove featured' : 'Feature post'}
                      >
                        <Sparkles
                          className={`w-3.5 h-3.5 ${post.isFeatured ? 'text-purple-400' : ''}`}
                        />
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() =>
                          onConfirm({
                            title: 'Delete post permanently?',
                            description: `Delete post by ${post.authorAlias}, including all comments, reactions, and ${post.images.length} attached image(s).`,
                            confirmLabel: 'Delete Permanently',
                            tone: 'danger',
                            onConfirm: () => runSingleAction(post, 'delete'),
                          })
                        }
                        className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-400"
                        title="Delete permanently"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Post Details & Associated Comments Modal */}
      {inspectedPost && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Post Details · {inspectedPost.authorAlias}
                </h3>
                <p className="text-[11px] font-mono-tabular text-slate-400">
                  ID: {inspectedPost.id} · Created {formatAdminDate(inspectedPost.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPost(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5">
              <div className="space-y-3">
                <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {inspectedPost.content || '(No text content)'}
                </p>
                {inspectedPost.images.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {inspectedPost.images.map((url, idx) => (
                      <img
                        key={idx}
                        src={url}
                        alt={`Post attachment ${idx + 1}`}
                        className="w-full h-28 object-cover rounded-lg border border-white/10"
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="border-t border-white/[0.08] pt-4 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Associated Comments & Replies ({inspectedComments.length})
                </div>
                {loadingComments ? (
                  <div className="flex items-center gap-2 text-xs text-slate-400 py-4">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    <span>Loading comments...</span>
                  </div>
                ) : inspectedComments.length === 0 ? (
                  <p className="text-xs text-slate-400">No comments on this post.</p>
                ) : (
                  <div className="space-y-2">
                    {inspectedComments.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-xl bg-[#090D16] border border-white/[0.06] p-3 flex items-start justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-slate-200">{c.authorAlias}</span>
                            {c.parentCommentId && (
                              <span className="text-[10px] uppercase text-purple-400">Reply</span>
                            )}
                            {c.isHidden && (
                              <span className="text-[10px] uppercase text-amber-400">Hidden</span>
                            )}
                            {c.isDeleted && (
                              <span className="text-[10px] uppercase text-rose-400">Deleted</span>
                            )}
                            <span className="font-mono-tabular text-[11px] text-slate-500">
                              {formatAdminDate(c.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-300 break-words">{c.content}</p>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              void handleInspectorCommentAction(c, c.isHidden ? 'restore' : 'hide')
                            }
                            className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                            title={c.isHidden ? 'Restore comment' : 'Hide comment'}
                          >
                            {c.isHidden ? (
                              <Eye className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onConfirm({
                                title: 'Delete comment permanently?',
                                description: `Remove comment by ${c.authorAlias} permanently.`,
                                confirmLabel: 'Delete',
                                tone: 'danger',
                                onConfirm: () => handleInspectorCommentAction(c, 'delete'),
                              })
                            }
                            className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-400"
                            title="Delete comment"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
