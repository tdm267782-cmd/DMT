import { useMemo, useState } from 'react';
import { Eye, EyeOff, Search, Trash2 } from 'lucide-react';
import { moderateAdminComment, type AdminCommentRecord } from '../../lib/adminApi';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  type ConfirmDialogState,
} from './AdminShared';

type CommentFilter = 'all' | 'comments' | 'replies' | 'hidden' | 'reported';

export function AdminCommentsManager({
  comments,
  loading,
  onReload,
  onToast,
  onConfirm,
}: {
  comments: AdminCommentRecord[];
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CommentFilter>('all');
  const [postFilter, setPostFilter] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const uniquePosts = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of comments) {
      if (!map.has(c.postId)) {
        map.set(c.postId, c.parentPostSnippet || c.postId.slice(0, 10));
      }
    }
    return Array.from(map.entries());
  }, [comments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return comments.filter((c) => {
      if (postFilter && c.postId !== postFilter) return false;
      if (filter === 'comments' && c.parentCommentId) return false;
      if (filter === 'replies' && !c.parentCommentId) return false;
      if (filter === 'hidden' && !c.isHidden) return false;
      if (filter === 'reported' && !(c.reportCount && c.reportCount > 0)) return false;
      if (!q) return true;
      return (
        c.content.toLowerCase().includes(q) ||
        c.authorAlias.toLowerCase().includes(q) ||
        c.postId.toLowerCase().includes(q) ||
        (c.parentPostSnippet || '').toLowerCase().includes(q)
      );
    });
  }, [comments, search, filter, postFilter]);

  async function handleAction(c: AdminCommentRecord, action: 'hide' | 'restore' | 'delete') {
    setBusyId(c.id);
    try {
      await moderateAdminComment({
        commentId: c.id,
        postId: c.postId,
        parentCommentId: c.parentCommentId,
        action,
      });
      onToast('success', `Comment ${action} completed.`);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Comment action failed.');
    } finally {
      setBusyId(null);
    }
  }

  if (loading && comments.length === 0) {
    return <AdminSkeletonBlock rows={7} />;
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3 sm:p-3.5 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search comments, author, or parent post..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="grid grid-cols-1 sm:flex items-center gap-2">
          <select
            aria-label="Filter comments by type"
            value={filter}
            onChange={(e) => setFilter(e.target.value as CommentFilter)}
            className="h-9 w-full sm:w-auto rounded-lg bg-[#090D16] border border-white/10 px-2.5 sm:px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="all">All ({comments.length})</option>
            <option value="comments">Top-level Comments</option>
            <option value="replies">Replies Only</option>
            <option value="hidden">Hidden</option>
            <option value="reported">Reported</option>
          </select>

          <select
            aria-label="Filter comments by parent post"
            value={postFilter}
            onChange={(e) => setPostFilter(e.target.value)}
            className="h-9 w-full sm:max-w-[240px] rounded-lg bg-[#090D16] border border-white/10 px-2.5 sm:px-3 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="">All Parent Posts</option>
            {uniquePosts.map(([id, snippet]) => (
              <option key={id} value={id}>
                {snippet.slice(0, 42)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <AdminEmptyState
          title="No comments match"
          description="Try resetting your comment filter or search query."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] divide-y divide-white/[0.06]">
          {filtered.map((c) => (
            <div key={c.id} className="p-3 sm:p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-100">{c.authorAlias}</span>
                  <span
                    className={`text-[10px] font-semibold uppercase ${
                      c.parentCommentId ? 'text-purple-400' : 'text-blue-400'
                    }`}
                  >
                    {c.parentCommentId ? 'Reply' : 'Comment'}
                  </span>
                  {c.isHidden && (
                    <span className="text-[10px] font-semibold uppercase text-amber-400">
                      Hidden
                    </span>
                  )}
                  {c.isRemoved && (
                    <span className="text-[10px] font-semibold uppercase text-rose-400">
                      Removed
                    </span>
                  )}
                  {c.reportCount && c.reportCount > 0 ? (
                    <span className="text-[10px] font-semibold uppercase text-rose-400 font-mono-tabular">
                      {c.reportCount} report(s)
                    </span>
                  ) : null}
                  <span className="font-mono-tabular text-[11px] text-slate-500">
                    {formatAdminDate(c.createdAt)}
                  </span>
                </div>

                <p className="text-xs text-slate-200 leading-relaxed break-words">{c.content}</p>

                <div className="text-[11px] text-slate-400 break-words">
                  Parent post ({c.parentPostAuthor || 'Anonymous'}):{' '}
                  <span className="text-slate-300">{c.parentPostSnippet || c.postId}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 w-full sm:w-auto pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-0 shrink-0">
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => void handleAction(c, c.isHidden ? 'restore' : 'hide')}
                  className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {c.isHidden ? (
                    <>
                      <Eye className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Restore</span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                      <span>Hide</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() =>
                    onConfirm({
                      title: 'Delete comment permanently?',
                      description: `Permanently delete this ${
                        c.parentCommentId ? 'reply' : 'comment'
                      } by ${c.authorAlias}.`,
                      confirmLabel: 'Delete Permanently',
                      tone: 'danger',
                      onConfirm: () => handleAction(c, 'delete'),
                    })
                  }
                  className="min-h-[34px] min-w-[34px] p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 inline-flex items-center justify-center disabled:opacity-50"
                  title="Delete permanently"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
