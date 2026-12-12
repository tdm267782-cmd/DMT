# Dark Monastalks

An anonymous social networking platform built as a single-page unified feed for text posts, photo posts, threaded comments and replies, server-validated reactions, and abuse reporting.

## Architecture

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router
- **Backend**: Node.js 22 + Express (`server.ts`)
- **Database & Admin Auth**: Firebase Firestore & Firebase Authentication (for backend/console administrators only)
- **Image Storage**: Supabase Storage Free Plan (bucket: `darkmonastalks-images`, WebP client compression, max 3 images/post, max 2 MB/image)

## Post Retention Rules

1. **Text-only posts (`postType: "text"`)**: Remain permanently (`hasExpiry: false`, `expiresAt: null`). Never deleted by automated cleanup.
2. **Photo-only (`postType: "photo"`) & text+photo (`postType: "text_photo"`) posts**: Automatically expire 30 days after publication (`hasExpiry: true`, `expiresAt: createdAt + 30 days`).
3. **Immediate feed hiding**: Expired photo posts are immediately hidden from the public feed and single-post URLs even while background deletion is running.
4. **Full cleanup**: `server/cleanup.ts` deletes expired photo posts, their Supabase Storage images (`darkmonastalks-images`), comments, replies, reactions, and reports without touching text-only posts.

## Local Development

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env`:

   ```bash
   cp .env.example .env
   ```

   Configure:
   - `VITE_SUPABASE_URL` — Your Supabase project URL
   - `VITE_SUPABASE_ANON_KEY` — Your Supabase public anon key
   - `SUPABASE_SERVICE_ROLE_KEY` — Server-only key for signed uploads and deleting expired images (never expose with `VITE_`)

3. **Run development server**

   ```bash
   npm run dev
   ```

   Runs on `http://localhost:3000`.

## Supabase Storage Setup (Free Plan — No Credit Card Required)

1. Create a free Supabase project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase dashboard and run `supabase/storage_policies.sql`. This creates the `darkmonastalks-images` bucket (2 MB file limit; `image/webp`, `image/jpeg`, `image/png`) and configures public read + controlled `posts/*` upload policies while preventing public object deletion.
3. Add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to your environment secrets.

## Firebase Configuration & Rules

- Client configuration lives in `firebase-applet-config.json`.
- Security rules live in `firestore.rules` and are linted via:

  ```bash
  npm run lint:rules
  ```

- Composite indexes are defined in `firestore.indexes.json`:

  ```bash
  firebase deploy --only firestore:rules,firestore:indexes
  ```

## Production Build & Vercel / Cloud Run Deployment

### Deploying to Vercel

This project includes `api/[...route].ts` and `vercel.json` so all `/api/*` validation, reaction, upload preparation, and cleanup cron routes run as Vercel Serverless Functions alongside the static Vite frontend.

1. Push your repository to GitHub and import it in Vercel.
2. Add these **Environment Variables** in Vercel (**Project Settings → Environment Variables**):
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (required for signed uploads and automatic 30-day expired image deletion)
   - `VOTER_TOKEN_SECRET` (any random 32+ character string)
   - `CRON_SECRET` (optional secret for Vercel daily cleanup cron)
3. Run `supabase/storage_policies.sql` in your Supabase SQL Editor so the `darkmonastalks-images` bucket and policies exist.
4. **Redeploy** on Vercel after adding or changing any `VITE_*` environment variables so Vite rebuilds with them.

### Deploying to Google Cloud Run

```bash
npm run build
NODE_ENV=production npm start
```

```bash
gcloud run deploy dark-monastalks \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars "NODE_ENV=production,VITE_SUPABASE_URL=https://your-project.supabase.co"
```

Attach `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VOTER_TOKEN_SECRET`, and `CRON_SECRET` via Cloud Run Secret Manager, and schedule Google Cloud Scheduler to call `POST /api/cron/cleanup` with `x-cron-secret`.
