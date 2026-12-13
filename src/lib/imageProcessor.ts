import type { PendingImage } from '../types';
import { getOrCreateVisitorId } from './identity';
import { getSupabaseClient, SUPABASE_BUCKET } from './supabaseClient';

export const MAX_IMAGES_PER_POST = 3;
export const MAX_COMPRESSED_BYTES = 250 * 1024; // 250 KB compressed limit
const DIMENSION_STEPS_PX = [1400, 1080, 820, 620, 460, 320];
const WEBP_QUALITY_STEPS = [0.84, 0.72, 0.58, 0.44, 0.32, 0.22];
const JPEG_QUALITY_STEPS = [0.8, 0.65, 0.5, 0.35, 0.24];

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

function drawResizedCanvas(img: HTMLImageElement, maxDim: number): HTMLCanvasElement {
  let targetW = img.naturalWidth || img.width;
  let targetH = img.naturalHeight || img.height;

  if (targetW > maxDim || targetH > maxDim) {
    const ratio = Math.min(maxDim / targetW, maxDim / targetH);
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
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas;
}

export async function compressImageToWebP(file: File): Promise<PendingImage> {
  if (!ALLOWED_INPUT_TYPES.has(file.type)) {
    throw new Error(`Unsupported image format for "${file.name}". Use JPEG, PNG, or WebP.`);
  }

  const img = await loadImageElement(file);
  const naturalMax = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const dimsToTry = Array.from(
    new Set(DIMENSION_STEPS_PX.map((d) => Math.min(naturalMax, d)).filter((d) => d > 0))
  ).sort((a, b) => b - a);

  let selectedBlob: Blob | null = null;
  let selectedMime = 'image/webp';
  let smallestBlob: Blob | null = null;
  let smallestMime = 'image/webp';

  for (const maxDim of dimsToTry) {
    const canvas = drawResizedCanvas(img, maxDim);

    let webpSupported = true;
    for (const quality of WEBP_QUALITY_STEPS) {
      const candidate = await canvasToBlob(canvas, 'image/webp', quality);
      if (!candidate || candidate.type !== 'image/webp') {
        webpSupported = false;
        break;
      }
      if (!smallestBlob || candidate.size < smallestBlob.size) {
        smallestBlob = candidate;
        smallestMime = 'image/webp';
      }
      if (candidate.size <= MAX_COMPRESSED_BYTES) {
        selectedBlob = candidate;
        selectedMime = 'image/webp';
        break;
      }
    }
    if (selectedBlob) break;

    if (!webpSupported) {
      for (const quality of JPEG_QUALITY_STEPS) {
        const candidate = await canvasToBlob(canvas, 'image/jpeg', quality);
        if (!candidate) continue;
        if (!smallestBlob || candidate.size < smallestBlob.size) {
          smallestBlob = candidate;
          smallestMime = 'image/jpeg';
        }
        if (candidate.size <= MAX_COMPRESSED_BYTES) {
          selectedBlob = candidate;
          selectedMime = 'image/jpeg';
          break;
        }
      }
      if (selectedBlob) break;
    }
  }

  if (!selectedBlob) {
    selectedBlob = smallestBlob;
    selectedMime = smallestMime;
  }

  if (!selectedBlob) {
    throw new Error(`Failed to compress "${file.name}".`);
  }

  if (selectedBlob.size > MAX_COMPRESSED_BYTES) {
    throw new Error(`"${file.name}" still exceeds 250 KB after compression. Choose a smaller image.`);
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
  const visitorId = getOrCreateVisitorId();
  const relayRes = await fetch('/api/uploads/relay', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': image.mimeType,
      'X-Object-Key': objectKey,
      'x-dm-visitor-id': visitorId,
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
  const visitorId = getOrCreateVisitorId();
  const prepRes = await fetch('/api/uploads/prepare', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contentType: image.mimeType,
      contentLength: image.compressedBytes,
      visitorId,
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
