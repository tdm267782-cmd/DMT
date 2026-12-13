export type FeedSort = 'relevant' | 'newest' | 'popular' | 'most_liked' | 'most_commented';
export type FeedTab = 'home' | 'write' | 'community' | 'notifications';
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
  isPinned?: boolean;
  pinnedAt?: Date | null;
  isFeatured?: boolean;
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
  enableTextPosts: boolean;
  enableImagePosts: boolean;
  enableComments: boolean;
  enableReplies: boolean;
  enableLikes: boolean;
  enableDislikes: boolean;
  enableNotifications: boolean;
  enablePublicFeed: boolean;
  enableReporting: boolean;
  enableNewVisitorInteractions: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  blockedKeywords: string[];
}

export interface SiteConfig {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  maintenanceEta: string | null;
  siteName: string;
  siteSubtitle: string;
  logoUrl: string;
  communityDescription: string;
  announcementEnabled: boolean;
  announcementBanner: string;
  announcementStartAt: string | null;
  announcementEndAt: string | null;
  enableTextPosts: boolean;
  enableImagePosts: boolean;
  enableComments: boolean;
  enableReplies: boolean;
  enableLikes: boolean;
  enableDislikes: boolean;
  enableNotifications: boolean;
  enablePublicFeed: boolean;
  enableReporting: boolean;
  enableNewVisitorInteractions: boolean;
  postingEnabled: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  guidelines: string[];
  updatedAt: Date | null;
}

export interface ModerationOverlays {
  hiddenPostIds: string[];
  deletedPostIds: string[];
  pinnedPostIds: string[];
  featuredPostIds: string[];
  editedPosts: Record<string, { content: string; editedAt: string | null }>;
  hiddenCommentIds: string[];
  deletedCommentIds: string[];
}

export interface VisitorRestrictionState {
  restricted: boolean;
  kicked?: boolean;
  reason?: string;
  banType?: 'kick' | 'temporary' | 'permanent';
  banScope?: string;
  expiresAt?: string | null;
}

export interface AdminReportItem {
  id: string;
  targetType: 'post' | 'comment';
  targetId: string;
  postId: string;
  reason: ReportReason;
  details: string;
  targetSnapshot?: string;
  targetAuthorAlias?: string;
  targetVisitorId?: string | null;
  targetIpHash?: string | null;
  status: 'pending' | 'reviewed' | 'dismissed' | 'action_taken';
  moderationNote?: string;
  resolvedBy?: string | null;
  createdAt: string;
  updatedAt?: string;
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

export type NotificationType = 'new_post' | 'comment' | 'like' | 'milestone';

export interface NotificationPreferences {
  enabled: boolean;
  newPosts: boolean;
  commentsOnMyPosts: boolean;
  likesOnMyPosts: boolean;
  milestones: boolean;
}

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  postId: string;
  createdAt: number;
  read: boolean;
}
