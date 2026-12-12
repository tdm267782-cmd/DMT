export type FeedSort = 'newest' | 'popular';
export type FeedTab = 'newest' | 'popular' | 'write';
export type ReactionType = 'like' | 'dislike';
export type PostType = 'text' | 'photo' | 'text_photo';
export type ReportReason =
  | 'harassment'
  | 'hate_speech'
  | 'doxxing'
  | 'spam'
  | 'nsfw'
  | 'other';

export interface Post {
  id: string;
  postType: PostType;
  hasExpiry: boolean;
  authorAlias: string;
  authorKeyHash?: string;
  isEdited?: boolean;
  editedAt?: Date | null;
  content: string;
  images: string[];
  imageKeys: string[];
  topics: string[];
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  engagementScore: number;
  status: 'active' | 'removed';
  createdAt: Date;
  expiresAt: Date | null;
}

export interface CommentItem {
  id: string;
  postId: string;
  parentCommentId: string;
  authorAlias: string;
  content: string;
  isRemoved: boolean;
  createdAt: Date;
  expiresAt: Date | null;
}

export interface ModerationSettings {
  postingEnabled: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  blockedKeywords: string[];
}

export interface PendingImage {
  id: string;
  fileName: string;
  previewUrl: string;
  blob: Blob;
  mimeType: string;
  originalBytes: number;
  compressedBytes: number;
}
