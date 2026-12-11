# Dark Monastalks — Firestore Security Specification

## 1. Data Invariants

1. **Retention & Post Type Integrity**:
   - `postType == 'text'` MUST have `images.size() == 0`, `content.size() > 0`, `hasExpiry == false`, and `expiresAt == null`.
   - `postType == 'photo'` MUST have `images.size() >= 1 && images.size() <= 3`, `content.size() == 0`, `hasExpiry == true`, and `expiresAt` between `request.time` and `+31 days`.
   - `postType == 'text_photo'` MUST have `images.size() >= 1 && images.size() <= 3`, `content.size() > 0`, `hasExpiry == true`, and `expiresAt` between `request.time` and `+31 days`.
2. **Immutable Post Fields**: Visitors cannot change `postType`, `hasExpiry`, `content`, `images`, `imageKeys`, `authorAlias`, `createdAt`, `expiresAt`, or `status`. Public updates are restricted to atomic counter increments/decrements bounded by `[-1, +1]`.
3. **Orphan Prevention & Expiry Lock**: Comments and Reactions under `/posts/{postId}` require the parent post to exist, be `'active'`, and not be an expired photo post (`hasExpiry == false || expiresAt > request.time`).
4. **Duplicate Reaction Prevention**: Reactions are keyed by validated `voterId` at `/posts/{postId}/reactions/{voterId}` with `type in ['like', 'dislike']`.
5. **Admin-Only Moderation & Report Privacy**: Reports at `/reports/{reportId}` can be submitted by visitors only for existing posts and can ONLY be read, updated, or deleted by verified administrators (`email_verified == true`).

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Shadow Field Injection on Post Create**: Creating a post with `{ ..., "isPinned": true }` -> Rejected by `hasOnly(...)`.
2. **Pre-Inflated Likes on Create**: Creating a post with `likesCount: 9999` -> Rejected by `likesCount == 0`.
3. **Image Limit Bypass**: Creating a post with 4 images -> Rejected by `images.size() <= 3`.
4. **Permanent Photo Post Spoof**: Creating a photo post with `hasExpiry: false` or `expiresAt: null` -> Rejected by `isValidPostShape()`.
5. **Expiring Text Post Spoof**: Creating a text-only post with `hasExpiry: true` -> Rejected by `isValidPostShape()`.
6. **Infinite Expiration Spoof**: Creating a photo post with `expiresAt` 10 years in the future -> Rejected by `expiresAt <= request.time + duration.value(31, 'd')`.
7. **Post Content Tampering via Update**: Visitor attempting to modify `content` or `postType` -> Rejected by `affectedKeys().hasOnly(...)`.
8. **Counter Bombing via Update**: Visitor updating `likesCount` by `+500` -> Rejected by delta bounds `[-1, +1]`.
9. **Orphaned Comment Write**: Creating a comment under `/posts/nonexistent_id/comments/c1` -> Rejected by parent `exists(...)`.
10. **Expired Photo Post Comment**: Commenting on an expired photo post -> Rejected by `isPostUnexpired(...)`.
11. **Unauthenticated Report Scraping**: Visitor listing `/reports` -> Rejected because only `isAdmin()` can read reports.
12. **Document ID Poisoning**: Creating a document with invalid ID characters or >128 chars -> Rejected by `isValidId()`.
