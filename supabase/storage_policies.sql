-- Create the public storage bucket for Dark Monastalks images (Free plan compatible)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'darkmonastalks-images',
  'darkmonastalks-images',
  true,
  2097152, -- 2 MB max per compressed image
  ARRAY['image/webp', 'image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/webp', 'image/jpeg', 'image/png'];

-- Enable public read access for images inside darkmonastalks-images
CREATE POLICY "Public read access for darkmonastalks-images"
ON storage.objects FOR SELECT
USING (bucket_id = 'darkmonastalks-images');

-- Allow anonymous uploads strictly under posts/ prefix (up to 2 MB & valid MIME enforced by bucket)
-- Note: Deletion and modification are intentionally withheld from anon/authenticated clients
-- so only the backend service_role key can delete expired images after 30 days.
CREATE POLICY "Controlled upload to darkmonastalks-images"
ON storage.objects FOR INSERT
WITH CHECK (
  bucket_id = 'darkmonastalks-images'
  AND name LIKE 'posts/%'
);
