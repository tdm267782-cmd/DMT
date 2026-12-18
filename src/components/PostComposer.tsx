import { useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type { ModerationSettings, PendingImage, Post } from '../types';
import { generateAnonymousAlias, formatBytes } from '../lib/identity';
import {
  compressImageToWebP,
  MAX_IMAGES_PER_POST,
  uploadPendingImageToSupabase,
} from '../lib/imageProcessor';
import {
  createPost,
  getReadableErrorMessage,
  registerPostExtras,
  validateContentOnServer,
} from '../lib/api';
import { triggerNewPostWebPush } from '../lib/notifications';

const QUICK_FLAIRS = [
  'confession',
  'advice',
  'rant',
  'spotted',
  'campus',
  'question',
  'funny',
] as const;

interface PostComposerProps {
  settings: ModerationSettings;
  storageConfigured: boolean;
  onPostCreated: (post: Post) => void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

export function PostComposer({
  settings,
  storageConfigured,
  onPostCreated,
  inputRef,
}: PostComposerProps) {
  const [authorName, setAuthorName] = useState<string>('');
  const [content, setContent] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [showPoll, setShowPoll] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const canSubmitAny = settings.postingEnabled && settings.enableNewVisitorInteractions;
  const maxImages = settings.enableImagePosts
    ? Math.min(MAX_IMAGES_PER_POST, settings.maxImagesPerPost)
    : 0;
  const maxLen = settings.maxPostLength || 2000;

  function hasFlair(tag: string): boolean {
    return new RegExp(`(^|\\s)#${tag}(\\b|$)`, 'i').test(content);
  }

  function handleToggleFlair(tag: string) {
    setErrorMsg(null);
    const active = hasFlair(tag);
    if (active) {
      const stripped = content
        .replace(new RegExp(`(^|\\s)#${tag}\\b`, 'gi'), ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      setContent(stripped);
      return;
    }
    const currentTags = content.match(/#[a-zA-Z0-9_]+/g) || [];
    if (currentTags.length >= 5) {
      setErrorMsg('Maximum 5 #topics allowed per post.');
      return;
    }
    const separator = content.length === 0 || /\s$/.test(content) ? '' : ' ';
    const candidate = `${content}${separator}#${tag}`;
    if (candidate.length <= maxLen) {
      setContent(candidate);
    } else {
      setErrorMsg(`Adding #${tag} exceeds the ${maxLen} character limit.`);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setErrorMsg(null);
    if (!canSubmitAny || !settings.enableImagePosts || maxImages === 0) {
      setErrorMsg('Image uploads are currently disabled by the administrator.');
      e.target.value = '';
      return;
    }
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const remaining = maxImages - pendingImages.length;
    if (remaining <= 0) {
      setErrorMsg(`Maximum ${maxImages} images allowed per post.`);
      e.target.value = '';
      return;
    }

    const toProcess = files.slice(0, remaining);
    if (files.length > remaining) {
      setErrorMsg(`Only ${remaining} more image(s) can be added (max ${maxImages}).`);
    }

    setIsCompressing(true);
    try {
      const compressed: PendingImage[] = [];
      for (const file of toProcess) {
        const item = await compressImageToWebP(file);
        compressed.push(item);
      }
      setPendingImages((prev) => [...prev, ...compressed]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process selected image.');
    } finally {
      setIsCompressing(false);
      e.target.value = '';
    }
  }

  function removeImage(id: string) {
    setPendingImages((prev) => {
      const target = prev.find((img) => img.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((img) => img.id !== id);
    });
    setErrorMsg(null);
  }

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!settings.postingEnabled) {
      setErrorMsg('New posts are temporarily paused by the administrator.');
      return;
    }

    if (!settings.enableNewVisitorInteractions) {
      setErrorMsg('New visitor submissions are temporarily paused by the administrator.');
      return;
    }

    const trimmed = content.trim();
    if (!trimmed && pendingImages.length === 0) {
      setErrorMsg('Write a thought or attach at least one image before publishing.');
      return;
    }

    if (pendingImages.length === 0 && !settings.enableTextPosts) {
      setErrorMsg('Text-only posts are currently disabled. Attach an image to post.');
      return;
    }

    if (pendingImages.length > 0 && !settings.enableImagePosts) {
      setErrorMsg('Image posts are currently disabled by the administrator.');
      return;
    }

    if (trimmed.length > maxLen) {
      setErrorMsg(`Post exceeds the ${maxLen} character limit.`);
      return;
    }

    let cleanPollQuestion: string | null = null;
    let cleanPollOptions: string[] | null = null;
    if (showPoll) {
      cleanPollQuestion = pollQuestion.trim().slice(0, 160);
      cleanPollOptions = pollOptions.map((o) => o.trim().slice(0, 80)).filter(Boolean);
      if (!cleanPollQuestion || cleanPollOptions.length < 2) {
        setErrorMsg('Enter a poll question and at least 2 options, or close the poll builder.');
        return;
      }
    }

    const remainingSec = Math.ceil((cooldownUntil - Date.now()) / 1000);
    if (remainingSec > 0) {
      setErrorMsg(`Please wait ${remainingSec}s before publishing another post.`);
      return;
    }

    setIsSubmitting(true);
    try {
      const resolvedAuthor = authorName.trim().slice(0, 36) || 'Anonymous';
      const uploadedUrls: string[] = [];
      const uploadedKeys: string[] = [];

      for (const img of pendingImages) {
        const res = await uploadPendingImageToSupabase(img);
        uploadedUrls.push(res.publicUrl);
        uploadedKeys.push(res.objectKey);
      }

      const validated = await validateContentOnServer({
        kind: 'post',
        content: trimmed,
        authorAlias: resolvedAuthor,
        images: uploadedUrls,
        maxLength: maxLen,
      });

      const created = await createPost({
        authorAlias: resolvedAuthor,
        content: validated.sanitized,
        images: uploadedUrls,
        imageKeys: uploadedKeys,
        topics: validated.topics,
        retentionDays: settings.postRetentionDays,
      });

      await registerPostExtras({
        postId: created.id,
        pollQuestion: cleanPollQuestion,
        pollOptions: cleanPollOptions,
      });

      const enrichedPost: Post = {
        ...created,
        poll:
          cleanPollQuestion && cleanPollOptions
            ? {
                question: cleanPollQuestion,
                options: cleanPollOptions,
                counts: cleanPollOptions.map(() => 0),
                totalVotes: 0,
                userVoteIndex: null,
              }
            : null,
      };

      pendingImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setPendingImages([]);
      setContent('');
      setShowPoll(false);
      setPollQuestion('');
      setPollOptions(['', '']);
      setCooldownUntil(Date.now() + 20_000);
      if (settings.enableNotifications) {
        void triggerNewPostWebPush(created.id);
      }
      onPostCreated(enrichedPost);
    } catch (err) {
      setErrorMsg(getReadableErrorMessage(err, 'Unable to publish post.'));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Create a post"
      className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] shadow-sm dark:shadow-[0_10px_30px_-15px_rgba(0,0,0,0.8)] overflow-hidden"
    >
      <div className="crimson-hairline" />
      <form onSubmit={handlePublish} className="p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA] flex-1 min-w-[200px]">
            <label htmlFor="composer-author-name" className="whitespace-nowrap shrink-0">
              Posting as
            </label>
            <input
              id="composer-author-name"
              type="text"
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              placeholder="Anonymous"
              maxLength={36}
              disabled={isSubmitting}
              className="flex-1 min-w-0 max-w-[240px] h-8 rounded-lg bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-2.5 text-xs font-semibold text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-500 dark:placeholder:text-zinc-400 focus:outline-none focus:border-[#B91C1C]"
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {authorName.trim() !== '' && (
              <button
                type="button"
                onClick={() => setAuthorName('')}
                disabled={isSubmitting}
                className="text-xs font-medium text-zinc-500 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white py-1.5 px-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#202020] whitespace-nowrap"
              >
                Use Anonymous
              </button>
            )}
            <button
              type="button"
              onClick={() => setAuthorName(generateAnonymousAlias())}
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:text-[#B91C1C] dark:hover:text-[#EF4444] transition-colors py-1.5 px-2.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-[#202020] whitespace-nowrap shrink-0"
              title="Generate a random anonymous alias"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Random Alias
            </button>
          </div>
        </div>

        <textarea
          ref={inputRef}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={
            !settings.postingEnabled
              ? 'New posting has been temporarily paused by the administrator.'
              : !settings.enableNewVisitorInteractions
                ? 'New visitor submissions are temporarily paused by the administrator.'
                : !settings.enableTextPosts
                  ? 'Text-only posts are disabled — add an image below to publish...'
                  : 'Speak into the dark. Tap a flair below or add #topics...'
          }
          disabled={!canSubmitAny || isSubmitting}
          rows={3}
          maxLength={maxLen}
          className="w-full resize-y min-h-[88px] max-h-[260px] rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 py-3 text-[15px] leading-relaxed text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#B91C1C] dark:focus:border-[#EF4444] transition-colors"
        />

        {/* One-Tap Category Flairs */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-[#A1A1AA] mr-1">
            Flairs:
          </span>
          {QUICK_FLAIRS.map((tag) => {
            const active = hasFlair(tag);
            return (
              <button
                key={tag}
                type="button"
                disabled={!canSubmitAny || isSubmitting}
                onClick={() => handleToggleFlair(tag)}
                className={`min-h-[28px] px-2.5 rounded-lg text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                    : 'bg-zinc-50 dark:bg-[#1E1E1E] border-zinc-200 dark:border-white/[0.08] text-zinc-600 dark:text-[#A1A1AA] hover:border-[#B91C1C]/60 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                #{tag}
              </button>
            );
          })}
        </div>

        {/* Optional Anonymous Poll Builder */}
        {showPoll && (
          <div className="rounded-xl bg-zinc-50 dark:bg-[#1B1B1D] border border-zinc-200 dark:border-white/[0.08] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-800 dark:text-[#F5F5F5] inline-flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                Anonymous Poll (2–4 options)
              </span>
              <button
                type="button"
                onClick={() => setShowPoll(false)}
                className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white px-2 py-1 rounded-md"
              >
                Remove Poll
              </button>
            </div>
            <input
              type="text"
              value={pollQuestion}
              onChange={(e) => setPollQuestion(e.target.value)}
              maxLength={160}
              disabled={isSubmitting}
              placeholder="Ask a question..."
              className="w-full h-9 rounded-lg bg-white dark:bg-[#232326] border border-zinc-200 dark:border-white/[0.08] px-3 text-xs font-medium text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-400 focus:outline-none focus:border-[#B91C1C]"
            />
            <div className="space-y-2">
              {pollOptions.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={opt}
                    onChange={(e) =>
                      setPollOptions((prev) =>
                        prev.map((item, i) => (i === idx ? e.target.value : item))
                      )
                    }
                    maxLength={80}
                    disabled={isSubmitting}
                    placeholder={`Option ${idx + 1}`}
                    className="flex-1 min-w-0 h-8 rounded-lg bg-white dark:bg-[#232326] border border-zinc-200 dark:border-white/[0.08] px-2.5 text-xs text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-400 focus:outline-none focus:border-[#B91C1C]"
                  />
                  {pollOptions.length > 2 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPollOptions((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label={`Remove option ${idx + 1}`}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
              {pollOptions.length < 4 && (
                <button
                  type="button"
                  onClick={() => setPollOptions((prev) => [...prev, ''])}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#B91C1C] dark:text-[#EF4444] hover:underline pt-0.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add option
                </button>
              )}
            </div>
          </div>
        )}

        {pendingImages.length > 0 && (
          <div className="grid grid-cols-3 gap-2.5">
            {pendingImages.map((img) => (
              <div
                key={img.id}
                className="relative group aspect-square rounded-xl overflow-hidden bg-zinc-100 dark:bg-[#202020] border border-zinc-200 dark:border-white/10"
              >
                <img
                  src={img.previewUrl}
                  alt={img.fileName}
                  className="w-full h-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => removeImage(img.id)}
                  aria-label={`Remove ${img.fileName}`}
                  className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/75 hover:bg-[#B91C1C] text-white flex items-center justify-center transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 to-transparent px-2 py-1 text-[10px] font-mono-tabular text-zinc-200 truncate">
                  WebP · {formatBytes(img.compressedBytes)}
                </div>
              </div>
            ))}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 px-3 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              onChange={handleFileSelect}
              className="hidden"
            />
            {settings.enableImagePosts && maxImages > 0 && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={
                  isCompressing ||
                  isSubmitting ||
                  pendingImages.length >= maxImages ||
                  !canSubmitAny
                }
                className="inline-flex items-center gap-2 min-h-[44px] sm:min-h-[38px] px-3 py-2 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] disabled:opacity-50 text-xs font-medium text-zinc-800 dark:text-[#F5F5F5] transition-colors whitespace-nowrap shrink-0"
              >
                {isCompressing ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#EF4444]" />
                ) : (
                  <ImagePlus className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                )}
                <span>
                  {isCompressing
                    ? 'Compressing...'
                    : `Images (${pendingImages.length}/${maxImages})`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowPoll((v) => !v)}
              disabled={!canSubmitAny || isSubmitting}
              className={`inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                showPoll
                  ? 'bg-[#B91C1C]/15 border border-[#B91C1C]/40 text-[#B91C1C] dark:text-[#EF4444]'
                  : 'bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-zinc-800 dark:text-[#F5F5F5]'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>Poll</span>
            </button>

            <span className="text-xs font-mono-tabular text-zinc-400 dark:text-zinc-500">
              {content.length}/{maxLen}
            </span>
          </div>

          <button
            type="submit"
            disabled={
              isSubmitting ||
              isCompressing ||
              !canSubmitAny ||
              (content.trim().length === 0 && pendingImages.length === 0) ||
              (pendingImages.length === 0 && !settings.enableTextPosts)
            }
            className="inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[40px] px-5 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] disabled:opacity-45 text-white text-sm font-semibold shadow-sm shadow-[#B91C1C]/30 transition-all whitespace-nowrap shrink-0"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Publishing...</span>
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                <span>Publish Post</span>
              </>
            )}
          </button>
        </div>

        <p className="text-[11px] text-zinc-500 dark:text-zinc-500 leading-relaxed pt-0.5">
          {!settings.enableImagePosts
            ? 'No registration required · Image uploads disabled by admin · Text-only posts remain permanently.'
            : pendingImages.length > 0
              ? `No registration required · Posts with images expire automatically after ${settings.postRetentionDays} days · Subject to rate limits and moderation.`
              : 'No registration required · Text-only posts remain permanently · Subject to rate limits and moderation.'}
          {!storageConfigured && settings.enableImagePosts ? '' : ''}
        </p>
      </form>
    </section>
  );
}
