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

module.exports = {
  MULTIPART_CHUNK_SIZE,
  recordUploadedAsset,
  saveUploadedAsset,
  mountMultipartUploadRoutes
};
