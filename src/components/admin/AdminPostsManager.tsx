import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  BarChart3,
  Check,
  CheckSquare,
  Copy,
  Eye,
  EyeOff,
  Filter,
  Heart,
  Loader2,
  Megaphone,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  ThumbsDown,
  Trash2,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import {
  fetchAdminPostComments,
  moderateAdminComment,
  moderateAdminPosts,
  type AdminCommentRecord,
  type AdminPostRecord,
} from '../../lib/adminApi';
import { createPost } from '../../lib/api';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  type ConfirmDialogState,
} from './AdminShared';
import { AdminQuickBanModal, type QuickBanDraft } from './AdminVisitorsAndBans';

type PostFilter =
  | 'all'
  | 'flagged'
  | 'official'
  | 'text'
  | 'image'
  | 'hidden'
  | 'pinned'
  | 'featured'
  | 'expired';
type PostSort = 'newest' | 'oldest' | 'popular' | 'views';

const DEFAULT_BUILT_IN_WATCHLIST = [
  'dox',
  'doxx',
  'leak',
  'nudes',
  'address',
  'phone number',
  'suicide',
  'kill yourself',
  'scam',
  'blackmail',
];

function extractHashtagsFromNotice(text: string): string[] {
  const matches = text.match(/#[a-zA-Z0-9_]{2,32}/g) || [];
  return Array.from(new Set(matches.map((m) => m.slice(1).toLowerCase()))).slice(0, 5);
}

export function AdminPostsManager({
  posts,
  watchlistKeywords = [],
  loading,
  initialSearch,
  onClearInitialSearch,
  onJumpToUser,
  onReload,
  onToast,
  onConfirm,
}: {
  posts: AdminPostRecord[];
  watchlistKeywords?: string[];
  loading: boolean;
  initialSearch?: string;
  onClearInitialSearch?: () => void;
  onJumpToUser?: (userQuery: string) => void;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [search, setSearch] = useState(initialSearch || '');
  const [filter, setFilter] = useState<PostFilter>('all');
  const [sort, setSort] = useState<PostSort>('newest');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [banDraft, setBanDraft] = useState<QuickBanDraft | null>(null);

  const [inspectedPost, setInspectedPost] = useState<AdminPostRecord | null>(null);
  const [inspectedComments, setInspectedComments] = useState<AdminCommentRecord[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [boostTargetPost, setBoostTargetPost] = useState<AdminPostRecord | null>(null);
  const [fakeLikesInput, setFakeLikesInput] = useState(0);
  const [fakeViewsInput, setFakeViewsInput] = useState(0);
  const [fakeDislikesInput, setFakeDislikesInput] = useState(0);
  const [viewsHiddenInput, setViewsHiddenInput] = useState(false);
  const [savingBoost, setSavingBoost] = useState(false);

  const [noticeModalOpen, setNoticeModalOpen] = useState(false);
  const [noticeAlias, setNoticeAlias] = useState('Dark Monastalks Admin');
  const [noticeContent, setNoticeContent] = useState('');
  const [noticePin, setNoticePin] = useState(true);
  const [publishingNotice, setPublishingNotice] = useState(false);

  useEffect(() => {
    if (typeof initialSearch === 'string' && initialSearch.trim()) {
      setSearch(initialSearch);
      setFilter('all');
    }
  }, [initialSearch]);

  const effectiveWatchlist = useMemo(() => {
    return Array.from(
      new Set(
        [...DEFAULT_BUILT_IN_WATCHLIST, ...watchlistKeywords]
          .map((w) => w.trim().toLowerCase())
          .filter(Boolean)
      )
    );
  }, [watchlistKeywords]);

  const flagReasonsByPostId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of posts) {
      if (p.isDeleted) continue;
      const reasons: string[] = [];
      if (p.reportCount > 0) {
        reasons.push(`${p.reportCount} report${p.reportCount === 1 ? '' : 's'}`);
      }
      const realDislikes = p.realDislikesCount ?? p.dislikesCount ?? 0;
      if (realDislikes >= 3) {
        reasons.push(`${realDislikes} real dislikes`);
      }
      const haystack = `${p.authorAlias} ${p.content} ${p.topics.join(' ')}`.toLowerCase();
      const matched = effectiveWatchlist.filter((kw) => haystack.includes(kw));
      if (matched.length > 0 && !p.isOfficial) {
        reasons.push(`Watchlist: ${matched.slice(0, 2).join(', ')}`);
      }
      if (reasons.length > 0) {
        map.set(p.id, reasons);
      }
    }
    return map;
  }, [posts, effectiveWatchlist]);

  const flaggedCount = flagReasonsByPostId.size;

  const filteredPosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = posts.filter((p) => {
      if (filter === 'flagged' && !flagReasonsByPostId.has(p.id)) return false;
      if (filter === 'official' && !p.isOfficial) return false;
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
        (p.authorVisitorId || '').toLowerCase().includes(q) ||
        (p.authorKeyHash || '').toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.topics.some((t) => t.toLowerCase().includes(q))
      );
    });

    rows.sort((a, b) => {
      if (filter === 'flagged') {
        const scoreA = a.reportCount * 10 + (a.realDislikesCount ?? 0);
        const scoreB = b.reportCount * 10 + (b.realDislikesCount ?? 0);
        if (scoreB !== scoreA) return scoreB - scoreA;
      }
      if (sort === 'oldest') return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (sort === 'popular') return b.engagementScore - a.engagementScore;
      if (sort === 'views') return (b.viewsCount ?? 0) - (a.viewsCount ?? 0);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    return rows;
  }, [posts, search, filter, sort, flagReasonsByPostId]);

  function handleSearchChange(next: string) {
    setSearch(next);
    if (!next.trim() && onClearInitialSearch) {
      onClearInitialSearch();
    }
  }

  function handleCopyAuthorId(id: string) {
    if (!id) return;
    navigator.clipboard?.writeText(id).then(
      () => {
        setCopiedId(id);
        onToast('info', `Copied ID: ${id}`);
        window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
      },
      () => onToast('info', `ID: ${id}`)
    );
  }

  function handleOpenBanForPost(post: AdminPostRecord) {
    if (!post.authorVisitorId && !post.authorIpHash) {
      onToast(
        'info',
        'This legacy post was published before visitor session tracking. Filter their other posts or delete this post directly.'
      );
      return;
    }
    setBanDraft({
      visitorId: post.authorVisitorId || '',
      ipHash: post.authorIpHash || '',
      ipHint: post.authorIpHint || '',
      banType: 'temporary',
      banScope: post.authorVisitorId ? 'visitor' : 'ip',
      durationPreset: '1440',
      customHours: '12',
      reason: `Moderation action on post ${post.id}`,
    });
  }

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

  function openBoostModal(post: AdminPostRecord) {
    setBoostTargetPost(post);
    setFakeLikesInput(Math.max(0, Number(post.fakeLikesOffset || 0)));
    setFakeViewsInput(Math.max(0, Number(post.fakeViewsOffset || 0)));
    setFakeDislikesInput(Math.max(0, Number(post.fakeDislikesOffset || 0)));
    setViewsHiddenInput(Boolean(post.viewsHidden));
  }

  async function handleSaveBoost(e: React.FormEvent) {
    e.preventDefault();
    if (!boostTargetPost || savingBoost) return;
    setSavingBoost(true);
    try {
      const nextLikes = Math.max(0, Math.floor(Number(fakeLikesInput) || 0));
      const nextDislikes = Math.max(0, Math.floor(Number(fakeDislikesInput) || 0));
      const nextViews = Math.max(0, Math.floor(Number(fakeViewsInput) || 0));
      await moderateAdminPosts({
        postId: boostTargetPost.id,
        action: 'set_engagement',
        fakeLikesOffset: nextLikes,
        fakeDislikesOffset: nextDislikes,
        fakeViewsOffset: nextViews,
        viewsHidden: viewsHiddenInput,
      });
      onToast(
        'success',
        `Saved post boosts (+${nextViews} views, +${nextLikes} likes, +${nextDislikes} dislikes${
          viewsHiddenInput ? ', views hidden' : ', views visible'
        }).`
      );
      setBoostTargetPost(null);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to save post boosts.');
    } finally {
      setSavingBoost(false);
    }
  }

  async function handlePublishOfficialNotice(e: React.FormEvent) {
    e.preventDefault();
    const cleanText = noticeContent.trim();
    if (!cleanText || publishingNotice) {
      onToast('error', 'Enter a message for the official notice.');
      return;
    }
    setPublishingNotice(true);
    try {
      const topics = extractHashtagsFromNotice(cleanText);
      const created = await createPost({
        authorAlias: noticeAlias.trim() || 'Dark Monastalks Admin',
        content: cleanText,
        images: [],
        imageKeys: [],
        topics: topics.length > 0 ? topics : ['announcement'],
        retentionDays: 30,
      });
      await moderateAdminPosts({ postId: created.id, action: 'mark_official' });
      if (noticePin) {
        await moderateAdminPosts({ postId: created.id, action: 'pin' });
      }
      onToast('success', 'Official Notice published to the public feed.');
      setNoticeContent('');
      setNoticeModalOpen(false);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to publish official notice.');
    } finally {
      setPublishingNotice(false);
    }
  }

  async function runSingleAction(
    post: AdminPostRecord,
    action:
      | 'hide'
      | 'restore'
      | 'pin'
      | 'unpin'
      | 'feature'
      | 'unfeature'
      | 'edit'
      | 'delete'
      | 'hide_views'
      | 'reveal_views'
      | 'mark_official'
      | 'unmark_official',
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
          : action === 'hide_views'
            ? 'Views hidden from public visitors on this post.'
            : action === 'reveal_views'
              ? 'Views revealed to public visitors on this post.'
              : action === 'mark_official'
                ? 'Official Notice badge added to post.'
                : action === 'unmark_official'
                  ? 'Official Notice badge removed.'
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
    action:
      | 'hide'
      | 'restore'
      | 'pin'
      | 'unpin'
      | 'feature'
      | 'unfeature'
      | 'hide_views'
      | 'reveal_views'
      | 'mark_official'
      | 'unmark_official'
      | 'delete'
  ) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;

    const execute = async () => {
      setBusyAction(`bulk:${action}`);
      try {
        const res = await moderateAdminPosts({ postIds: ids, action });
        onToast(
          'success',
          `${res.updatedCount} post(s) updated (${action.replace('_', ' ')}).${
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
      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3 sm:p-3.5 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 sm:min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search content, alias, dm_vis_ ID, post ID, or #topic..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-2">
          <select
            aria-label="Filter posts"
            value={filter}
            onChange={(e) => setFilter(e.target.value as PostFilter)}
            className="h-9 w-full sm:w-auto rounded-lg bg-[#090D16] border border-white/10 px-2.5 sm:px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="all">All Posts ({posts.length})</option>
            <option value="flagged">Flagged Queue ({flaggedCount})</option>
            <option value="official">Official Notices</option>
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
            className="h-9 w-full sm:w-auto rounded-lg bg-[#090D16] border border-white/10 px-2.5 sm:px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="newest">Sort: Newest</option>
            <option value="oldest">Sort: Oldest</option>
            <option value="popular">Sort: Most Popular</option>
            <option value="views">Sort: Most Viewed</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setFilter((prev) => (prev === 'flagged' ? 'all' : 'flagged'))}
            className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
              filter === 'flagged'
                ? 'bg-rose-600 border-rose-500 text-white'
                : flaggedCount > 0
                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-200 hover:bg-rose-500/25'
                  : 'bg-[#090D16] border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Flagged Queue</span>
            <span className="font-mono-tabular px-1.5 py-0.5 rounded bg-black/25 text-[10px]">
              {flaggedCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setNoticeModalOpen(true)}
            className="h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Megaphone className="w-3.5 h-3.5" />
            <span>Publish Official Notice</span>
          </button>
        </div>
      </div>

      {search.trim() && (
        <div className="rounded-xl bg-blue-500/10 border border-blue-500/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-200">
          <span className="min-w-0 break-all">
            Filtering posts matching: <strong className="font-mono-tabular">{search.trim()}</strong>{' '}
            ({filteredPosts.length} found)
          </span>
          <button
            type="button"
            onClick={() => handleSearchChange('')}
            className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-slate-100 text-[11px] font-medium shrink-0"
          >
            Clear filter
          </button>
        </div>
      )}

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="rounded-xl bg-blue-500/10 border border-blue-500/35 px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-blue-200 font-mono-tabular">
            {selectedIds.size} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'hide', label: 'Hide' },
                { id: 'restore', label: 'Restore' },
                { id: 'pin', label: 'Pin' },
                { id: 'unpin', label: 'Unpin' },
                { id: 'feature', label: 'Feature' },
                { id: 'mark_official', label: 'Official' },
                { id: 'hide_views', label: 'Hide Views' },
                { id: 'reveal_views', label: 'Reveal Views' },
                { id: 'delete', label: 'Delete' },
              ] as const
            ).map((action) => (
              <button
                key={action.id}
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void runBulkAction(action.id)}
                className={`px-2.5 py-1.5 rounded-lg font-semibold transition-colors disabled:opacity-50 ${
                  action.id === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-[#0F172A] border border-white/10 hover:border-blue-400 text-slate-200'
                }`}
              >
                {action.label}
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
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b border-white/[0.06] text-[11px] text-slate-400">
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
              const exactLookupId = post.authorVisitorId || post.authorKeyHash || '';
              const flagReasons = flagReasonsByPostId.get(post.id) || [];
              return (
                <div key={post.id} className="p-3 sm:p-4 space-y-2.5 hover:bg-white/[0.02] transition-colors">
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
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
                      <div className="min-w-0 space-y-1.5 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-slate-100">{post.authorAlias}</span>
                          <span className="font-mono-tabular text-[11px] text-slate-500">
                            #{post.id.slice(0, 10)}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {post.images.length > 0 ? `${post.images.length} img` : 'text-only'}
                          </span>
                          {post.isOfficial && (
                            <span className="text-[10px] font-semibold uppercase text-emerald-300 bg-emerald-500/15 px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                              <ShieldCheck className="w-3 h-3" />
                              Official
                            </span>
                          )}
                          {post.pollQuestion && (
                            <span className="text-[10px] font-semibold uppercase text-purple-300 bg-purple-500/15 px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                              <BarChart3 className="w-3 h-3" />
                              Poll
                            </span>
                          )}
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
                          {post.viewsHidden && (
                            <span className="text-[10px] font-semibold uppercase text-slate-300 bg-slate-700/60 px-1.5 py-0.5 rounded">
                              Views Hidden
                            </span>
                          )}
                          {((post.fakeViewsOffset ?? 0) > 0 ||
                            (post.fakeLikesOffset ?? 0) > 0 ||
                            (post.fakeDislikesOffset ?? 0) > 0) && (
                            <span className="text-[10px] font-semibold uppercase text-blue-300 bg-blue-500/15 px-1.5 py-0.5 rounded font-mono-tabular">
                              Fake +{post.fakeViewsOffset ?? 0}V / +{post.fakeLikesOffset ?? 0}L / +{post.fakeDislikesOffset ?? 0}D
                            </span>
                          )}
                          {post.isExpired && (
                            <span className="text-[10px] font-semibold uppercase text-rose-400">
                              Expired
                            </span>
                          )}
                          {flagReasons.map((reason) => (
                            <span
                              key={reason}
                              className="text-[10px] font-semibold uppercase text-rose-200 bg-rose-500/20 border border-rose-500/35 px-1.5 py-0.5 rounded inline-flex items-center gap-1"
                            >
                              <AlertTriangle className="w-2.5 h-2.5 text-rose-400" />
                              {reason}
                            </span>
                          ))}
                          {post.authorActiveBan && (
                            <span className="text-[10px] font-semibold uppercase text-rose-300 bg-rose-500/15 px-1.5 py-0.5 rounded">
                              Banned: {post.authorActiveBan.banType}
                            </span>
                          )}
                        </div>

                        {/* Author Identity Strip: exact User ID searchable in Users & Posts tabs */}
                        {exactLookupId ? (
                          <div className="rounded-lg bg-[#090D16] border border-white/[0.06] px-2.5 py-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px]">
                            <span className="text-slate-400 shrink-0">
                              {post.authorVisitorId ? 'User ID:' : 'Legacy Author Key:'}
                            </span>
                            <code className="font-mono-tabular text-blue-300 break-all">
                              {exactLookupId}
                            </code>
                            <div className="flex flex-wrap items-center gap-1 ml-auto">
                              <button
                                type="button"
                                onClick={() => handleCopyAuthorId(exactLookupId)}
                                className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 inline-flex items-center gap-1"
                                title="Copy exact User ID"
                              >
                                {copiedId === exactLookupId ? (
                                  <Check className="w-3 h-3 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                <span>Copy ID</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSearchChange(exactLookupId)}
                                className="px-2 py-0.5 rounded bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 inline-flex items-center gap-1"
                                title="View all posts made by this user"
                              >
                                <Filter className="w-3 h-3" />
                                <span>All Their Posts</span>
                              </button>
                              {onJumpToUser && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToUser(exactLookupId)}
                                  className="px-2 py-0.5 rounded bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 inline-flex items-center gap-1"
                                  title="Open in User Management tab"
                                >
                                  <Users className="w-3 h-3" />
                                  <span>In Users Tab</span>
                                </button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500">
                            No tracked visitor ID stored on this legacy post
                          </div>
                        )}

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
                            {(post.viewsCount ?? 0).toLocaleString()} views · {post.likesCount} likes ·{' '}
                            {post.dislikesCount} dislikes · {post.commentsCount} comments
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 w-full md:w-auto pt-2 md:pt-0 border-t border-white/[0.06] md:border-0 shrink-0">
                      <button
                        type="button"
                        onClick={() => void openPostInspector(post)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 inline-flex items-center gap-1"
                        title="Inspect post details and comments"
                      >
                        <MessageSquare className="w-3.5 h-3.5 text-blue-400" />
                        <span>Details</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openBoostModal(post)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-xs font-medium inline-flex items-center gap-1"
                        title="Add fake likes, views, or dislikes"
                      >
                        <TrendingUp className="w-3.5 h-3.5" />
                        <span>Boost Stats</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() =>
                          void runSingleAction(post, post.viewsHidden ? 'reveal_views' : 'hide_views')
                        }
                        className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 ${
                          post.viewsHidden
                            ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
                            : 'bg-white/[0.05] hover:bg-white/[0.1] text-slate-300'
                        }`}
                        title={
                          post.viewsHidden
                            ? 'Reveal views counter on this post'
                            : 'Hide views counter on this post'
                        }
                      >
                        {post.viewsHidden ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        )}
                        <span>{post.viewsHidden ? 'Reveal Views' : 'Hide Views'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenBanForPost(post)}
                        className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-medium inline-flex items-center gap-1"
                        title="Ban or kick this post's author"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>Ban User</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() =>
                          void runSingleAction(
                            post,
                            post.isOfficial ? 'unmark_official' : 'mark_official'
                          )
                        }
                        className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 ${
                          post.isOfficial
                            ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300'
                            : 'bg-white/[0.05] hover:bg-white/[0.1] text-slate-300'
                        }`}
                        title={
                          post.isOfficial
                            ? 'Remove Official Notice badge'
                            : 'Mark as Official Notice'
                        }
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>{post.isOfficial ? 'Unmark Official' : 'Official'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingPostId(isEditingThis ? null : post.id);
                          setEditDraft(post.content);
                        }}
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 inline-flex items-center justify-center"
                        title="Edit post content"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => void runSingleAction(post, post.isHidden ? 'restore' : 'hide')}
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 inline-flex items-center justify-center"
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
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 inline-flex items-center justify-center"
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
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 inline-flex items-center justify-center"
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
                        className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 inline-flex items-center justify-center"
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
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        >
          <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-white/[0.08] flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-semibold text-slate-100">
                  Post Details · {inspectedPost.authorAlias}
                </h3>
                <p className="text-[11px] font-mono-tabular text-slate-400 break-all">
                  Post ID: {inspectedPost.id} · Created {formatAdminDate(inspectedPost.createdAt)} ·{' '}
                  {(inspectedPost.viewsCount ?? 0).toLocaleString()} views · {inspectedPost.likesCount} likes ·{' '}
                  {inspectedPost.commentsCount} comments
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPost(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
              {(inspectedPost.authorVisitorId || inspectedPost.authorKeyHash) && (
                <div className="rounded-xl bg-[#090D16] border border-white/[0.08] p-3 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-400">
                      {inspectedPost.authorVisitorId ? 'Exact User ID:' : 'Legacy Author Key:'}
                    </span>
                    <code className="font-mono-tabular text-blue-300 break-all">
                      {inspectedPost.authorVisitorId || inspectedPost.authorKeyHash}
                    </code>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyAuthorId(
                          inspectedPost.authorVisitorId || inspectedPost.authorKeyHash || ''
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy ID</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleSearchChange(
                          inspectedPost.authorVisitorId || inspectedPost.authorKeyHash || ''
                        );
                        setInspectedPost(null);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 inline-flex items-center gap-1"
                    >
                      <Filter className="w-3 h-3" />
                      <span>All Posts By Author</span>
                    </button>
                    {onJumpToUser && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetId =
                            inspectedPost.authorVisitorId || inspectedPost.authorKeyHash || '';
                          setInspectedPost(null);
                          onJumpToUser(targetId);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 inline-flex items-center gap-1"
                      >
                        <Users className="w-3 h-3" />
                        <span>Open in User Management</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenBanForPost(inspectedPost)}
                      className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 font-medium inline-flex items-center gap-1"
                    >
                      <Ban className="w-3 h-3" />
                      <span>Ban User</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed break-words">
                  {inspectedPost.content || '(No text content)'}
                </p>
                {inspectedPost.images.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {inspectedPost.images.map((url, idx) => (
                      <img
                        key={idx}
                        src={url}
                        alt={`Post attachment ${idx + 1}`}
                        className="w-full h-36 sm:h-28 object-cover rounded-lg border border-white/10"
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
                        className="rounded-xl bg-[#090D16] border border-white/[0.06] p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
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

      {/* Boost Fake Engagement & Views Visibility Modal */}
      {boostTargetPost && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        >
          <form
            onSubmit={handleSaveBoost}
            className="w-full max-w-lg rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl overflow-hidden"
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.08] flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-blue-400" />
                  <span>Boost Engagement & Views</span>
                </h3>
                <p className="text-[11px] font-mono-tabular text-slate-400 truncate">
                  {boostTargetPost.authorAlias} · Post #{boostTargetPost.id.slice(0, 12)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBoostTargetPost(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 text-xs">
              {(
                [
                  {
                    label: 'Fake Views Added',
                    icon: Eye,
                    accent: 'text-blue-400',
                    real: boostTargetPost.realViewsCount ?? boostTargetPost.viewsCount ?? 0,
                    value: fakeViewsInput,
                    setValue: setFakeViewsInput,
                    presets: [50, 250, 1000, 5000],
                  },
                  {
                    label: 'Fake Likes Added',
                    icon: Heart,
                    accent: 'text-emerald-400',
                    real: boostTargetPost.realLikesCount ?? boostTargetPost.likesCount ?? 0,
                    value: fakeLikesInput,
                    setValue: setFakeLikesInput,
                    presets: [10, 50, 100, 500],
                  },
                  {
                    label: 'Fake Dislikes Added',
                    icon: ThumbsDown,
                    accent: 'text-amber-400',
                    real: boostTargetPost.realDislikesCount ?? boostTargetPost.dislikesCount ?? 0,
                    value: fakeDislikesInput,
                    setValue: setFakeDislikesInput,
                    presets: [5, 25, 50, 100],
                  },
                ] as const
              ).map((metric) => {
                const Icon = metric.icon;
                const safeVal = Math.max(0, Math.floor(Number(metric.value) || 0));
                const publicTotal = metric.real + safeVal;
                return (
                  <div
                    key={metric.label}
                    className="rounded-xl bg-[#090D16] border border-white/[0.06] p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
                        <Icon className={`w-3.5 h-3.5 ${metric.accent}`} />
                        <span>{metric.label}</span>
                      </span>
                      <span className="text-[11px] font-mono-tabular text-slate-400">
                        Real: {metric.real.toLocaleString()} · Public Total:{' '}
                        <strong className="text-slate-100">{publicTotal.toLocaleString()}</strong>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={1000000000}
                        value={metric.value}
                        onChange={(e) =>
                          metric.setValue(Math.max(0, Math.floor(Number(e.target.value) || 0)))
                        }
                        className="w-28 h-9 rounded-lg bg-[#0F172A] border border-white/15 px-3 text-slate-100 font-mono-tabular focus:outline-none focus:border-blue-500"
                      />
                      <div className="flex flex-wrap items-center gap-1">
                        {metric.presets.map((inc) => (
                          <button
                            key={inc}
                            type="button"
                            onClick={() => metric.setValue((prev) => Math.max(0, prev + inc))}
                            className="px-2 py-1.5 rounded-lg bg-white/[0.06] hover:bg-blue-500/20 hover:text-blue-200 text-slate-300 font-mono-tabular text-[11px]"
                          >
                            +{inc}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => metric.setValue(0)}
                          className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-rose-500/20 hover:text-rose-200 text-slate-400 text-[11px]"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              <div className="rounded-xl bg-[#090D16] border border-white/[0.06] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-100">
                    {viewsHiddenInput ? 'Views Hidden on This Post' : 'Views Visible on This Post'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Hide or reveal the views counter for normal visitors on this post.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={!viewsHiddenInput}
                  onClick={() => setViewsHiddenInput((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                    !viewsHiddenInput ? 'bg-blue-600' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white transition ${
                      !viewsHiddenInput ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3.5 border-t border-white/[0.08] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setBoostTargetPost(null)}
                disabled={savingBoost}
                className="px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBoost}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {savingBoost && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Boosts & Visibility</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Publish Official Notice Modal */}
      {noticeModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        >
          <form
            onSubmit={handlePublishOfficialNotice}
            className="w-full max-w-lg rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl overflow-hidden"
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.08] flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>Publish Official Notice</span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Publishes directly to the feed with a verified Official Notice badge.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNoticeModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-slate-400 block">Official Author Label</label>
                <input
                  type="text"
                  value={noticeAlias}
                  onChange={(e) => setNoticeAlias(e.target.value)}
                  maxLength={48}
                  className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-slate-400 block">Notice Content (supports #hashtags)</label>
                <textarea
                  value={noticeContent}
                  onChange={(e) => setNoticeContent(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="Write an official campus notice, community rule reminder, or announcement..."
                  className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={noticePin}
                  onChange={(e) => setNoticePin(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>Pin Official Notice to top of feed</span>
              </label>
            </div>

            <div className="px-4 sm:px-5 py-3.5 border-t border-white/[0.08] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setNoticeModalOpen(false)}
                disabled={publishingNotice}
                className="px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={publishingNotice || !noticeContent.trim()}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {publishingNotice ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Megaphone className="w-3.5 h-3.5" />
                )}
                <span>Publish Official Notice</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <AdminQuickBanModal
        draft={banDraft}
        onChange={setBanDraft}
        onClose={() => setBanDraft(null)}
        onSuccess={onReload}
        onToast={onToast}
        onConfirm={onConfirm}
      />
    </div>
  );
}
