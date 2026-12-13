import { Clock, Flame, ShieldAlert, TrendingUp } from 'lucide-react';
import type { Post } from '../types';

interface CommunityPanelsProps {
  activePostsCount: number;
  activeUsersCount: number;
  totalUsersCount: number;
  posts: Post[];
  selectedTopic: string | null;
  retentionDays: number;
  communityDescription?: string;
  guidelines?: string[];
  onSelectTopic: (topic: string | null) => void;
}

const FALLBACK_GUIDELINES = [
  'No harassment, threats, hate speech, or targeted bullying.',
  'Never share private personal details, addresses, or phone numbers.',
  'Text-only posts stay permanently; photo posts purge after 30 days.',
  'Rate limits and spam filters protect against flooding and abuse.',
];

export function CommunityPanels({
  activePostsCount,
  activeUsersCount,
  totalUsersCount,
  posts,
  selectedTopic,
  retentionDays,
  communityDescription,
  guidelines,
  onSelectTopic,
}: CommunityPanelsProps) {
  const topicCounts = new Map<string, number>();
  let totalCommentsInFeed = 0;

  for (const post of posts) {
    totalCommentsInFeed += post.commentsCount;
    for (const tag of post.topics) {
      topicCounts.set(tag, (topicCounts.get(tag) || 0) + 1);
    }
  }

  const trending = Array.from(topicCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const displayGuidelines =
    guidelines && guidelines.length > 0 ? guidelines : FALLBACK_GUIDELINES;

  return (
    <div className="space-y-5">
      {/* Community Statistics & Description */}
      <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
          <Flame className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
          <span>Community Pulse</span>
        </div>
        {communityDescription && communityDescription.trim() && (
          <p className="text-xs text-zinc-600 dark:text-[#A1A1AA] leading-relaxed">
            {communityDescription}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-3">
            <div className="text-xl font-bold font-mono-tabular text-zinc-900 dark:text-[#F5F5F5]">
              {activeUsersCount}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">Active Users</div>
          </div>
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-3">
            <div className="text-xl font-bold font-mono-tabular text-zinc-900 dark:text-[#F5F5F5]">
              {totalUsersCount}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">Total Users</div>
          </div>
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-3">
            <div className="text-xl font-bold font-mono-tabular text-zinc-900 dark:text-[#F5F5F5]">
              {activePostsCount}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">Active Posts</div>
          </div>
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-3">
            <div className="text-xl font-bold font-mono-tabular text-zinc-900 dark:text-[#F5F5F5]">
              {totalCommentsInFeed}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">Feed Replies</div>
          </div>
        </div>
        <div className="flex items-start gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA] pt-0.5 leading-relaxed">
          <Clock className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444] shrink-0 mt-0.5" />
          <span>
            Text-only posts remain permanently · Posts with images expire in {retentionDays} days
          </span>
        </div>
      </section>

      {/* Trending Topics */}
      <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
            <TrendingUp className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
            <span>Trending Topics</span>
          </div>
          {selectedTopic && (
            <button
              type="button"
              onClick={() => onSelectTopic(null)}
              className="text-xs font-medium text-[#B91C1C] dark:text-[#EF4444] hover:underline"
            >
              Clear
            </button>
          )}
        </div>

        {trending.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
            Add #hashtags to your posts to surface trending discussions.
          </p>
        ) : (
          <div className="space-y-1">
            {trending.map(([tag, count]) => {
              const isSelected = selectedTopic === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onSelectTopic(isSelected ? null : tag)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors ${
                    isSelected
                      ? 'bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444] font-semibold'
                      : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#202020]'
                  }`}
                >
                  <span className="truncate">#{tag}</span>
                  <span className="text-xs font-mono-tabular text-zinc-400 dark:text-zinc-500">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Guidelines & Honest Privacy Notice */}
      <section
        id="guidelines-panel"
        className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2.5"
      >
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
          <ShieldAlert className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
          <span>Guidelines & Safety</span>
        </div>
        <ul className="space-y-1.5 text-xs text-zinc-600 dark:text-[#A1A1AA] leading-relaxed">
          {displayGuidelines.map((line, index) => (
            <li key={`${index}-${line.slice(0, 16)}`}>
              {index + 1}. {line}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
