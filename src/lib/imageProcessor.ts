import type { PendingImage } from '../types';
import { getSupabaseClient, SUPABASE_BUCKET } from './supabaseClient';

export const MAX_IMAGES_PER_POST = 3;
export const MAX_COMPRESSED_BYTES = 2 * 1024 * 1024;
const MAX_DIMENSION_PX = 1600;

const ALLOWED_INPUT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Unable to decode image "${file.name}".`));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

export async function compressImageToWebP(file: File): Promise<PendingImage> {
  if (!ALLOWED_INPUT_TYPES.has(file.type)) {
    throw new Error(`Unsupported image format for "${file.name}". Use JPEG, PNG, or WebP.`);
  }

  const img = await loadImageElement(file);
  let targetW = img.naturalWidth || img.width;
  let targetH = img.naturalHeight || img.height;

  if (targetW > MAX_DIMENSION_PX || targetH > MAX_DIMENSION_PX) {
    const ratio = Math.min(MAX_DIMENSION_PX / targetW, MAX_DIMENSION_PX / targetH);
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas rendering context unavailable.');
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let selectedBlob: Blob | null = null;
  let selectedMime = 'image/webp';

  for (const quality of [0.85, 0.72, 0.58, 0.44]) {
    const candidate = await canvasToBlob(canvas, 'image/webp', quality);
    if (candidate && candidate.type === 'image/webp') {
      selectedBlob = candidate;
      selectedMime = 'image/webp';
      if (candidate.size <= MAX_COMPRESSED_BYTES) break;
    }
  }

  if (!selectedBlob) {
    for (const quality of [0.82, 0.65, 0.48]) {
      const candidate = await canvasToBlob(canvas, 'image/jpeg', quality);
      if (candidate) {
        selectedBlob = candidate;
        selectedMime = 'image/jpeg';
        if (candidate.size <= MAX_COMPRESSED_BYTES) break;
      }
    }
  }

  if (!selectedBlob) {
    throw new Error(`Failed to compress "${file.name}".`);
  }

  if (selectedBlob.size > MAX_COMPRESSED_BYTES) {
    throw new Error(`"${file.name}" still exceeds 2 MB after compression. Choose a smaller image.`);
  }

  const previewUrl = URL.createObjectURL(selectedBlob);
  return {
    id: crypto.randomUUID(),
    fileName: file.name,
    previewUrl,
    blob: selectedBlob,
    mimeType: selectedMime,
    originalBytes: file.size,
    compressedBytes: selectedBlob.size,
  };
}

async function uploadViaRelay(
  objectKey: string,
  image: PendingImage
): Promise<{ publicUrl: string; objectKey: string }> {
  const relayRes = await fetch('/api/uploads/relay', {
    method: 'POST',
    headers: {
      'Content-Type': image.mimeType,
      'X-Object-Key': objectKey,
    },
    body: image.blob,
  });

  let relayData: { ok?: boolean; publicUrl?: string; objectKey?: string; error?: string } | null = null;
  try {
    const raw = await relayRes.text();
    relayData = raw ? JSON.parse(raw) : null;
  } catch {
    relayData = null;
  }

  if (!relayRes.ok || !relayData?.ok || !relayData.publicUrl) {
    throw new Error(
      relayData?.error || `Server image relay failed (${relayRes.status}).`
    );
  }

  return {
    publicUrl: relayData.publicUrl,
    objectKey: relayData.objectKey || objectKey,
  };
}

export async function uploadPendingImageToSupabase(image: PendingImage): Promise<{
  publicUrl: string;
  objectKey: string;
}> {
  const prepRes = await fetch('/api/uploads/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contentType: image.mimeType,
      contentLength: image.compressedBytes,
    }),
  });

  let prepData: {
    mode?: 'signed' | 'direct';
    bucket?: string;
    objectKey?: string;
    publicUrl?: string;
    supabaseUrl?: string;
    supabaseAnonKey?: string;
    token?: string;
    signedUrl?: string;
    error?: string;
    code?: string;
  } | null = null;

  try {
    const raw = await prepRes.text();
    prepData = raw ? JSON.parse(raw) : null;
  } catch {
    prepData = null;
  }

  if (!prepRes.ok || !prepData?.objectKey || !prepData?.publicUrl) {
    throw new Error(
      prepData?.error || `Image upload authorization failed (${prepRes.status}).`
    );
  }

  const supabase = getSupabaseClient(prepData.supabaseUrl, prepData.supabaseAnonKey);
  const bucketName = prepData.bucket || SUPABASE_BUCKET;

  try {
    if (prepData.mode === 'signed' && prepData.token && supabase) {
      const { error } = await supabase.storage
        .from(bucketName)
        .uploadToSignedUrl(prepData.objectKey, prepData.token, image.blob, {
          contentType: image.mimeType,
        });

      if (!error) {
        return {
          publicUrl: prepData.publicUrl,
          objectKey: prepData.objectKey,
        };
      }

      if (!/failed to fetch|network|fetch/i.test(error.message || '')) {
        throw new Error(error.message || 'Failed to upload image to Supabase Storage.');
      }
      return await uploadViaRelay(prepData.objectKey, image);
    }

    if (prepData.mode === 'signed' && prepData.signedUrl) {
      const putRes = await fetch(prepData.signedUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': image.mimeType,
        },
        body: image.blob,
      });
      if (putRes.ok) {
        return {
          publicUrl: prepData.publicUrl,
          objectKey: prepData.objectKey,
        };
      }
      return await uploadViaRelay(prepData.objectKey, image);
    }

    if (!supabase) {
      return await uploadViaRelay(prepData.objectKey, image);
    }

    const { error } = await supabase.storage
      .from(bucketName)
      .upload(prepData.objectKey, image.blob, {
        contentType: image.mimeType,
        cacheControl: '2592000',
        upsert: false,
      });

    if (!error) {
      return {
        publicUrl: prepData.publicUrl,
        objectKey: prepData.objectKey,
      };
    }

    const rawMsg = error.message || 'Failed to upload image to Supabase Storage.';
    if (/failed to fetch|network|load failed/i.test(rawMsg)) {
      return await uploadViaRelay(prepData.objectKey, image);
    }
    if (/bucket|not found|row-level security|policy|unauthorized/i.test(rawMsg)) {
      throw new Error(
        `Supabase Storage rejected the upload (${rawMsg}). Run supabase/storage_policies.sql in your Supabase SQL Editor so the "darkmonastalks-images" bucket and upload policy exist.`
      );
    }
    throw new Error(rawMsg);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      return await uploadViaRelay(prepData.objectKey, image);
    }
    throw err;
  }
}
