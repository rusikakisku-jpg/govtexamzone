const d1 = require('../db/d1Client');
const r2 = require('../storage/r2Client');
const { toAbsoluteAssetUrl } = require('./adminHost');

const MULTIPART_CHUNK_SIZE = 6 * 1024 * 1024; // 6 MiB (>= Cloudflare R2 5 MiB min part size)

/**
 * Persist an already-uploaded asset record in uploads table with full public URL.
 */
async function recordUploadedAsset(uploadRes, req = null, siteSettings = null) {
  uploadRes.fileUrl = toAbsoluteAssetUrl(uploadRes.fileUrl, req, siteSettings);
  await d1.prepare(`
    INSERT INTO uploads (original_name, file_key, file_url, storage_type, mime_type, file_size)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    uploadRes.originalName,
    uploadRes.fileKey,
    uploadRes.fileUrl,
    uploadRes.storageType,
    uploadRes.mimeType,
    uploadRes.size
  ).run();
  return uploadRes;
}

/**
 * Upload an incoming multer file to R2/local storage and record it in uploads table with full public URL.
 */
async function saveUploadedAsset(file, req = null, siteSettings = null) {
  const uploadRes = await r2.uploadFile(file.buffer, file.originalname, file.mimetype);
  return recordUploadedAsset(uploadRes, req, siteSettings);
}

/**
 * Mount chunked multipart R2/local upload routes (/r2/multipart/*) onto an authenticated router.
 */
function mountMultipartUploadRoutes(router, express) {
  const rawPartMiddleware = express.raw({
    type: 'application/octet-stream',
    limit: '20mb'
  });

  router.post('/r2/multipart/init', async (req, res) => {
    try {
      const filename = String(req.body?.filename || '').trim();
      const mimeType = String(req.body?.mimeType || 'application/octet-stream').trim();
      const fileSize = Number(req.body?.fileSize || 0);

      if (!filename || !Number.isFinite(fileSize) || fileSize <= 0) {
        return res.status(400).json({ error: 'Valid filename and fileSize are required.' });
      }

      const session = await r2.createMultipartUpload(filename, mimeType);
      res.json({
        success: true,
        uploadId: session.uploadId,
        fileKey: session.fileKey,
        storageType: session.storageType,
        chunkSize: MULTIPART_CHUNK_SIZE
      });
    } catch (err) {
      console.error('Multipart init error:', err);
      res.status(500).json({ error: err.message || 'Failed to initialize multipart upload' });
    }
  });

  router.post('/r2/multipart/part', (req, res, next) => {
    rawPartMiddleware(req, res, (err) => {
      if (err) {
        return res.status(err.status || 413).json({ error: err.message || 'Chunk upload failed' });
      }
      next();
    });
  }, async (req, res) => {
    try {
      const uploadId = String(req.query.uploadId || '').trim();
      const fileKey = String(req.query.fileKey || '').trim();
      const partNumber = Number(req.query.partNumber);

      if (!uploadId || !fileKey || !Number.isInteger(partNumber) || partNumber < 1) {
        return res.status(400).json({ error: 'uploadId, fileKey, and partNumber are required.' });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Empty chunk payload.' });
      }

      const part = await r2.uploadMultipartPart(fileKey, uploadId, partNumber, req.body);
      res.json({ success: true, partNumber: part.partNumber, etag: part.etag });
    } catch (err) {
      console.error('Multipart part error:', err);
      res.status(500).json({ error: err.message || 'Failed to upload chunk part' });
    }
  });

  router.post('/r2/multipart/complete', async (req, res) => {
    try {
      const { uploadId, fileKey, parts, filename, mimeType, fileSize } = req.body || {};
      if (!uploadId || !fileKey || !Array.isArray(parts) || parts.length === 0) {
        return res.status(400).json({ error: 'uploadId, fileKey, and parts are required.' });
      }

      const uploadRes = await r2.completeMultipartUpload(
        String(fileKey),
        String(uploadId),
        parts,
        String(filename || fileKey),
        String(mimeType || 'application/octet-stream'),
        Number(fileSize || 0)
      );
      await recordUploadedAsset(uploadRes, req, res.locals.settings);

      res.json({
        success: true,
        location: uploadRes.fileUrl,
        url: uploadRes.fileUrl,
        fileKey: uploadRes.fileKey,
        fileSize: uploadRes.size,
        originalName: uploadRes.originalName,
        storageType: uploadRes.storageType
      });
    } catch (err) {
      console.error('Multipart complete error:', err);
      res.status(500).json({ error: err.message || 'Failed to merge uploaded chunks' });
    }
  });

  router.post('/r2/multipart/abort', async (req, res) => {
    try {
      const { uploadId, fileKey } = req.body || {};
      await r2.abortMultipartUpload(fileKey ? String(fileKey) : '', uploadId ? String(uploadId) : '');
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to abort multipart upload' });
    }
  });
}

/**
 * Derive a readable filename when a shared R2 object lacks a local D1 uploads row.
 */
function deriveOriginalNameFromKey(fileKey) {
  const key = String(fileKey || '');
  return key.replace(/^\d{10,}-/, '') || key;
}

/**
 * Resolve asset URL under the current site's public origin (unless R2_PUBLIC_URL overrides it).
 */
function resolveSiteAssetUrl(fileKey, fallbackUrl, req = null, siteSettings = null, r2PublicUrl = '') {
  const configuredPublicBase = String(r2PublicUrl || '').trim().replace(/\/+$/, '');
  if (configuredPublicBase && fileKey) {
    return `${configuredPublicBase}/${fileKey}`;
  }
  if (fileKey) {
    return toAbsoluteAssetUrl(`/uploads/${fileKey}`, req, siteSettings);
  }
  return toAbsoluteAssetUrl(fallbackUrl, req, siteSettings);
}

/**
 * Merge shared R2 bucket objects with local D1 metadata so both sites list all shared
 * documents while rendering copyable URLs under each site's own domain.
 */
function mergeSharedR2Files(rawUploads = [], rawR2Files = [], req = null, siteSettings = null, r2PublicUrl = '') {
  const localByKey = new Map();
  for (const row of (rawUploads || [])) {
    if (row && row.file_key && !localByKey.has(row.file_key)) {
      localByKey.set(row.file_key, row);
    }
  }

  const seenKeys = new Set();
  const merged = [];

  for (const r2Obj of (rawR2Files || [])) {
    if (!r2Obj || !r2Obj.fileKey) continue;
    seenKeys.add(r2Obj.fileKey);
    const local = localByKey.get(r2Obj.fileKey);
    const formattedR2Date = r2Obj.lastModified
      ? new Date(r2Obj.lastModified).toISOString().replace('T', ' ').slice(0, 19)
      : '';
    merged.push({
      id: local?.id || '',
      original_name: local?.original_name || deriveOriginalNameFromKey(r2Obj.fileKey),
      file_key: r2Obj.fileKey,
      file_url: resolveSiteAssetUrl(r2Obj.fileKey, r2Obj.fileUrl, req, siteSettings, r2PublicUrl),
      storage_type: r2Obj.storageType || local?.storage_type || 'r2',
      mime_type: local?.mime_type || '',
      file_size: r2Obj.size ?? local?.file_size ?? 0,
      created_at: local?.created_at || formattedR2Date,
      is_shared: !local
    });
  }

  // Keep any local fallback or legacy D1 records that are not present in the current R2 listing
  for (const row of (rawUploads || [])) {
    if (!row || (row.file_key && seenKeys.has(row.file_key))) continue;
    merged.push({
      ...row,
      file_url: resolveSiteAssetUrl(row.file_key, row.file_url, req, siteSettings, row.storage_type === 'r2' ? r2PublicUrl : ''),
      is_shared: false
    });
  }

  return merged;
}

module.exports = {
  MULTIPART_CHUNK_SIZE,
  recordUploadedAsset,
  saveUploadedAsset,
  mountMultipartUploadRoutes,
  mergeSharedR2Files
};
