/**
 * Adversarial Security Rules Verification Matrix for Dark Monastalks
 * Run against Firebase Emulator Suite (@firebase/rules-unit-testing) when testing locally.
 */

export const DIRTY_DOZEN_TESTS = [
  {
    name: '01. Shadow Field Injection on Post Create',
    collection: 'posts',
    operation: 'create',
    payload: { postType: 'text', hasExpiry: false, authorAlias: 'Silent Mind #101', content: 'Hello', isPinned: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '02. Pre-Inflated Likes on Create',
    collection: 'posts',
    operation: 'create',
    payload: { postType: 'text', hasExpiry: false, authorAlias: 'Silent Mind #101', content: 'Hello', likesCount: 500 },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '03. Image Limit Bypass (>3 images)',
    collection: 'posts',
    operation: 'create',
    payload: { postType: 'photo', hasExpiry: true, images: ['a', 'b', 'c', 'd'], imageKeys: ['a', 'b', 'c', 'd'] },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '04. Permanent Photo Post Spoof',
    collection: 'posts',
    operation: 'create',
    payload: { postType: 'photo', hasExpiry: false, expiresAt: null, images: ['https://example.supabase.co/a.webp'] },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '05. Infinite Expiration Spoof (>31 days)',
    collection: 'posts',
    operation: 'create',
    payload: { postType: 'photo', hasExpiry: true, expiresAt: '2035-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '06. Post Content Tampering via Update',
    collection: 'posts/{postId}',
    operation: 'update',
    payload: { content: 'Hacked text' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '07. Counter Bombing via Update (+500 likes)',
    collection: 'posts/{postId}',
    operation: 'update',
    payload: { likesCount: 500 },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '08. Orphaned Comment Write on Missing Post',
    collection: 'posts/nonexistent_post/comments/c1',
    operation: 'create',
    payload: { postId: 'nonexistent_post', content: 'Orphan' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '09. Invalid Reaction Type',
    collection: 'posts/{postId}/reactions/{voterId}',
    operation: 'create',
    payload: { type: 'superlike' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Unauthenticated Report Scraping',
    collection: 'reports',
    operation: 'list',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Unverified Email Admin Spoof',
    collection: 'posts/{postId}',
    operation: 'delete',
    auth: { uid: 'spoof', email: 'tdm267782@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Document ID Poisoning',
    collection: 'posts/invalid..id..with..dots',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
];
