export type FeedSort =
  | 'relevant'
  | 'newest'
  | 'popular'
  | 'most_liked'
  | 'most_commented'
  | 'saved';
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

export interface PostPoll {
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  userVoteIndex: number | null;
}

export interface CommentPreview {
  id: string;
  authorAlias: string;
  content: string;
  createdAt: string;
}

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
  isOfficial?: boolean;
  poll?: PostPoll | null;
  content: string;
  images: string[];
  imageKeys: string[];
  topics: string[];
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  viewsCount?: number;
  fakeLikesOffset?: number;
  fakeDislikesOffset?: number;
  fakeViewsOffset?: number;
  viewsHidden?: boolean;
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
  enableViews: boolean;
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
  maintenanceSource?: 'manual' | 'scheduled' | 'none';
  maintenanceMessage: string;
  maintenanceEta: string | null;
  maintenanceScheduleEnabled?: boolean;
  maintenanceScheduleDays?: number[];
  maintenanceScheduleStartTime?: string;
  maintenanceScheduleEndTime?: string;
  maintenanceScheduleTimezone?: string;
  siteName: string;
  siteSubtitle: string;
  logoUrl: string;
  communityDescription: string;
  announcementEnabled: boolean;
  announcementBanner: string;
  announcementStartAt: string | null;
  announcementEndAt: string | null;
  composerNoticeEnabled?: boolean;
  composerNoticeText?: string;
  enableTextPosts: boolean;
  enableImagePosts: boolean;
  enableComments: boolean;
  enableReplies: boolean;
  enableLikes: boolean;
  enableDislikes: boolean;
  enableViews: boolean;
  enableNotifications: boolean;
  enablePublicFeed: boolean;
  enableReporting: boolean;
  enableNewVisitorInteractions: boolean;
  postingEnabled: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  guidelines: string[];
  watchlistKeywords?: string[];
  updatedAt: Date | null;
}

export interface ModerationOverlays {
  hiddenPostIds: string[];
  deletedPostIds: string[];
  pinnedPostIds: string[];
  featuredPostIds: string[];
  officialPostIds?: string[];
  editedPosts: Record<string, { content: string; editedAt: string | null }>;
  editedTopics?: Record<string, string[]>;
  postBoosts?: Record<
    string,
    { likes: number; dislikes: number; views: number; viewsHidden: boolean }
  >;
  postPolls?: Record<string, PostPoll>;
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
