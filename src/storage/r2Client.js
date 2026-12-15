const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand
} = require('@aws-sdk/client-s3');
const config = require('../config/env');

const LOCAL_UPLOADS_DIR = path.resolve('uploads');

class R2Client {
  constructor() {
    // 1. Native Cloudflare R2 Bucket Binding (when running inside Cloudflare Workers)
    const nativeR2 = globalThis.STORAGE_BUCKET || (globalThis.__CF_ENV__ && globalThis.__CF_ENV__.STORAGE_BUCKET);
    if (nativeR2 && typeof nativeR2.put === 'function') {
      this.nativeR2 = nativeR2;
      this.isNativeR2 = true;
      this.isR2Configured = true;
      console.log('☁️ Native Cloudflare R2 Object Storage binding connected');
      return;
    }

    this.isR2Configured = config.cloudflare.r2.isConfigured;
    this.s3Client = null;

    if (this.isR2Configured) {
      const { accountId, accessKeyId, secretAccessKey } = config.cloudflare.r2;
      this.s3Client = new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId,
          secretAccessKey
        }
      });
      console.log('☁️ Cloudflare R2 Object Storage client initialized for bucket:', config.cloudflare.r2.bucketName);
    } else {
      console.log('📁 Local Storage active (Fallback mode). Uploads stored at:', LOCAL_UPLOADS_DIR);
      try {
        if (typeof fs.existsSync === 'function' && typeof fs.mkdirSync === 'function') {
          if (!fs.existsSync(LOCAL_UPLOADS_DIR)) {
            fs.mkdirSync(LOCAL_UPLOADS_DIR, { recursive: true });
          }
        }
      } catch (err) {
        // Safe: Cloudflare Workers does not support local fs.mkdirSync
      }
    }
  }

  getNativeR2() {
    if (this.nativeR2) return this.nativeR2;
    const nativeR2 = globalThis.STORAGE_BUCKET || (globalThis.__CF_ENV__ && globalThis.__CF_ENV__.STORAGE_BUCKET);
    if (nativeR2 && typeof nativeR2.put === 'function') {
      this.nativeR2 = nativeR2;
      this.isNativeR2 = true;
      this.isR2Configured = true;
      return nativeR2;
    }
    return null;
  }

  // Generate safe unique key
  generateFileKey(originalName) {
    const timestamp = Date.now();
    const cleanName = (originalName || 'file')
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-')
      .replace(/-+/g, '-');
    return `${timestamp}-${cleanName}`;
  }

  // Validate safe flat object key (no path traversal)
  isSafeFileKey(fileKey) {
    return typeof fileKey === 'string' && /^[a-zA-Z0-9._-]+$/.test(fileKey) && !fileKey.includes('..');
  }

  // Resolve public file URL for a stored key
  resolveFileUrl(fileKey, isLocal = false) {
    if (isLocal) {
      return `/uploads/${fileKey}`;
    }
    const nativeR2 = this.getNativeR2();
    if (nativeR2) {
      const publicBase = config.cloudflare.r2.publicUrl || '/uploads';
      return `${publicBase}/${fileKey}`;
    }
    const publicBase = config.cloudflare.r2.publicUrl ||
      `https://${config.cloudflare.r2.bucketName}.${config.cloudflare.r2.accountId}.r2.cloudflarestorage.com`;
    return `${publicBase}/${fileKey}`;
  }

  // Resolve safe local chunk staging directory
  getLocalChunkDir(uploadId) {
    if (typeof uploadId !== 'string' || !/^local-[a-f0-9]{24}$/.test(uploadId)) {
      throw new Error('Invalid local upload session ID');
    }
    return path.join(LOCAL_UPLOADS_DIR, '.chunks', uploadId);
  }

  // Start a multipart upload (R2 Native -> R2 S3 -> Local disk staging)
  async createMultipartUpload(originalName, mimeType) {
    const fileKey = this.generateFileKey(originalName);
    const resolvedMime = mimeType || 'application/octet-stream';

    const nativeR2 = this.getNativeR2();
    if (nativeR2 && typeof nativeR2.createMultipartUpload === 'function') {
      const upload = await nativeR2.createMultipartUpload(fileKey, {
        httpMetadata: { contentType: resolvedMime }
      });
      return { uploadId: upload.uploadId, fileKey, storageType: 'r2' };
    }

    if (this.isR2Configured && this.s3Client) {
      const command = new CreateMultipartUploadCommand({
        Bucket: config.cloudflare.r2.bucketName,
        Key: fileKey,
        ContentType: resolvedMime
      });
      const response = await this.s3Client.send(command);
      return { uploadId: response.UploadId, fileKey, storageType: 'r2' };
    }

    const uploadId = `local-${crypto.randomBytes(12).toString('hex')}`;
    const chunkDir = this.getLocalChunkDir(uploadId);
    fs.mkdirSync(chunkDir, { recursive: true });
    return { uploadId, fileKey, storageType: 'local' };
  }

  // Upload a single part/chunk into an active multipart upload
  async uploadMultipartPart(fileKey, uploadId, partNumber, buffer) {
    if (!this.isSafeFileKey(fileKey)) {
      throw new Error('Invalid file key');
    }
    const num = Number(partNumber);
    if (!Number.isInteger(num) || num < 1 || num > 10000) {
      throw new Error('Invalid part number');
    }

    const nativeR2 = this.getNativeR2();
    if (nativeR2 && typeof nativeR2.resumeMultipartUpload === 'function') {
      const upload = nativeR2.resumeMultipartUpload(fileKey, uploadId);
      const uploadedPart = await upload.uploadPart(num, buffer);
      return { partNumber: uploadedPart.partNumber, etag: uploadedPart.etag };
    }

    if (this.isR2Configured && this.s3Client) {
      const command = new UploadPartCommand({
        Bucket: config.cloudflare.r2.bucketName,
        Key: fileKey,
        UploadId: uploadId,
        PartNumber: num,
        Body: buffer
      });
      const response = await this.s3Client.send(command);
      return { partNumber: num, etag: response.ETag };
    }

    const chunkDir = this.getLocalChunkDir(uploadId);
    if (!fs.existsSync(chunkDir)) {
      throw new Error('Upload session expired or missing');
    }
    const partPath = path.join(chunkDir, `part-${String(num).padStart(5, '0')}`);
    fs.writeFileSync(partPath, buffer);
    return { partNumber: num, etag: `local-${num}` };
  }

  // Merge/complete all uploaded parts into a single stored object
  async completeMultipartUpload(fileKey, uploadId, parts, originalName, mimeType, totalSize = 0) {
    if (!this.isSafeFileKey(fileKey)) {
      throw new Error('Invalid file key');
    }
    if (!Array.isArray(parts) || parts.length === 0) {
      throw new Error('No uploaded parts supplied');
    }

    const sortedParts = [...parts]
      .map(p => ({ partNumber: Number(p.partNumber), etag: String(p.etag || '') }))
      .filter(p => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag)
      .sort((a, b) => a.partNumber - b.partNumber);

    if (sortedParts.length === 0) {
      throw new Error('Valid uploaded parts are required');
    }

    const resolvedMime = mimeType || 'application/octet-stream';
    const numericSize = Number(totalSize) || 0;

    const nativeR2 = this.getNativeR2();
    if (nativeR2 && typeof nativeR2.resumeMultipartUpload === 'function') {
      const upload = nativeR2.resumeMultipartUpload(fileKey, uploadId);
      const obj = await upload.complete(sortedParts);
      return {
        fileKey,
        fileUrl: this.resolveFileUrl(fileKey, false),
        originalName: originalName || fileKey,
        mimeType: resolvedMime,
        size: (obj && typeof obj.size === 'number') ? obj.size : numericSize,
        storageType: 'r2'
      };
    }

    if (this.isR2Configured && this.s3Client) {
      const command = new CompleteMultipartUploadCommand({
        Bucket: config.cloudflare.r2.bucketName,
        Key: fileKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: sortedParts.map(p => ({ PartNumber: p.partNumber, ETag: p.etag }))
        }
      });
      await this.s3Client.send(command);
      return {
        fileKey,
        fileUrl: this.resolveFileUrl(fileKey, false),
        originalName: originalName || fileKey,
        mimeType: resolvedMime,
        size: numericSize,
        storageType: 'r2'
      };
    }

    // Local disk fallback: sequentially append chunks without holding the full file in RAM
    const chunkDir = this.getLocalChunkDir(uploadId);
    fs.mkdirSync(LOCAL_UPLOADS_DIR, { recursive: true });
    const targetPath = path.join(LOCAL_UPLOADS_DIR, fileKey);
    const fd = fs.openSync(targetPath, 'w');
    let mergedSize = 0;
    try {
      for (const p of sortedParts) {
        const partPath = path.join(chunkDir, `part-${String(p.partNumber).padStart(5, '0')}`);
        if (!fs.existsSync(partPath)) {
          throw new Error(`Missing chunk part ${p.partNumber}`);
        }
        const chunkBuf = fs.readFileSync(partPath);
        fs.writeSync(fd, chunkBuf, 0, chunkBuf.length);
        mergedSize += chunkBuf.length;
      }
    } finally {
      fs.closeSync(fd);
      try {
        fs.rmSync(chunkDir, { recursive: true, force: true });
      } catch (e) {}
    }

    return {
      fileKey,
      fileUrl: this.resolveFileUrl(fileKey, true),
      originalName: originalName || fileKey,
      mimeType: resolvedMime,
      size: mergedSize || numericSize,
      storageType: 'local'
    };
  }

  // Abort/cleanup an incomplete multipart upload
  async abortMultipartUpload(fileKey, uploadId) {
    if (!uploadId) return false;
    try {
      const nativeR2 = this.getNativeR2();
      if (nativeR2 && typeof nativeR2.resumeMultipartUpload === 'function' && this.isSafeFileKey(fileKey)) {
        const upload = nativeR2.resumeMultipartUpload(fileKey, uploadId);
        await upload.abort();
        return true;
      }

      if (this.isR2Configured && this.s3Client && this.isSafeFileKey(fileKey)) {
        const command = new AbortMultipartUploadCommand({
          Bucket: config.cloudflare.r2.bucketName,
          Key: fileKey,
          UploadId: uploadId
        });
        await this.s3Client.send(command);
        return true;
      }

      if (/^local-[a-f0-9]{24}$/.test(String(uploadId))) {
        const chunkDir = this.getLocalChunkDir(uploadId);
        fs.rmSync(chunkDir, { recursive: true, force: true });
        return true;
      }
    } catch (err) {
      console.warn('Multipart abort warning:', err.message);
    }
    return false;
  }

  // Upload file buffer
  async uploadFile(buffer, originalName, mimeType) {
    const fileKey = this.generateFileKey(originalName);

    // 1. Native Cloudflare R2 Bucket Binding
    const nativeR2 = this.getNativeR2();
    if (nativeR2) {
      try {
        await nativeR2.put(fileKey, buffer, {
          httpMetadata: { contentType: mimeType || 'application/octet-stream' }
        });
        const publicBase = config.cloudflare.r2.publicUrl || `/uploads`;
        const fileUrl = `${publicBase}/${fileKey}`;
        return {
          fileKey,
          fileUrl,
          originalName,
          mimeType,
          size: buffer ? buffer.length : 0,
          storageType: 'r2'
        };
      } catch (err) {
        console.error('Native Cloudflare R2 Upload failed:', err);
        throw err;
      }
    }

    // 2. AWS S3 SDK Client for Remote R2
    if (this.isR2Configured && this.s3Client) {
      try {
        const command = new PutObjectCommand({
          Bucket: config.cloudflare.r2.bucketName,
          Key: fileKey,
          Body: buffer,
          ContentType: mimeType
        });

        await this.s3Client.send(command);

        const publicBase = config.cloudflare.r2.publicUrl || 
          `https://${config.cloudflare.r2.bucketName}.${config.cloudflare.r2.accountId}.r2.cloudflarestorage.com`;
        const fileUrl = `${publicBase}/${fileKey}`;

        return {
          fileKey,
          fileUrl,
          originalName,
          mimeType,
          size: buffer ? buffer.length : 0,
          storageType: 'r2'
        };
      } catch (err) {
        console.error('Cloudflare R2 Upload failed:', err);
        throw err;
      }
    }

    // 3. Local storage fallback (Node.js VPS mode)
    try {
      const targetPath = path.join(LOCAL_UPLOADS_DIR, fileKey);
      fs.writeFileSync(targetPath, buffer);
      const fileUrl = `/uploads/${fileKey}`;

      return {
        fileKey,
        fileUrl,
        originalName,
        mimeType,
        size: buffer ? buffer.length : 0,
        storageType: 'local'
      };
    } catch (err) {
      console.warn('Local file write skipped:', err.message);
      return {
        fileKey,
        fileUrl: `/uploads/${fileKey}`,
        originalName,
        mimeType,
        size: buffer ? buffer.length : 0,
        storageType: 'memory'
      };
    }
  }

  // Delete file
  async deleteFile(fileKey) {
    const nativeR2 = this.getNativeR2();
    if (nativeR2) {
      try {
        await nativeR2.delete(fileKey);
        return true;
      } catch (err) {
        console.error('Native Cloudflare R2 Delete failed:', err);
        return false;
      }
    }

    if (this.isR2Configured && this.s3Client) {
      try {
        const command = new DeleteObjectCommand({
          Bucket: config.cloudflare.r2.bucketName,
          Key: fileKey
        });
        await this.s3Client.send(command);
        return true;
      } catch (err) {
        console.error('Cloudflare R2 Delete failed:', err);
        return false;
      }
    }

    // Local deletion
    try {
      const targetPath = path.join(LOCAL_UPLOADS_DIR, fileKey);
      if (typeof fs.existsSync === 'function' && fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
        return true;
      }
    } catch (err) {
      console.warn('Local file delete skipped:', err.message);
    }
    return false;
  }

  // List recent uploaded files (newest first across shared bucket)
  async listFiles() {
    const sortAndLimit = (items) =>
      items
        .sort((a, b) => new Date(b.lastModified || 0).getTime() - new Date(a.lastModified || 0).getTime())
        .slice(0, 200);

    const nativeR2 = this.getNativeR2();
    if (nativeR2) {
      try {
        const allItems = [];
        let cursor;
        do {
          const listed = await nativeR2.list({ limit: 500, ...(cursor ? { cursor } : {}) });
          for (const item of (listed.objects || [])) {
            allItems.push({
              fileKey: item.key,
              fileUrl: `${config.cloudflare.r2.publicUrl || '/uploads'}/${item.key}`,
              size: item.size,
              lastModified: item.uploaded,
              storageType: 'r2'
            });
          }
          cursor = listed.truncated ? listed.cursor : undefined;
        } while (cursor && allItems.length < 1000);
        return sortAndLimit(allItems);
      } catch (err) {
        console.error('Native Cloudflare R2 list files error:', err);
        return [];
      }
    }

    if (this.isR2Configured && this.s3Client) {
      try {
        const publicBase = config.cloudflare.r2.publicUrl ||
          `https://${config.cloudflare.r2.bucketName}.${config.cloudflare.r2.accountId}.r2.cloudflarestorage.com`;
        const allItems = [];
        let continuationToken;
        do {
          const command = new ListObjectsV2Command({
            Bucket: config.cloudflare.r2.bucketName,
            MaxKeys: 500,
            ...(continuationToken ? { ContinuationToken: continuationToken } : {})
          });
          const response = await this.s3Client.send(command);
          for (const item of (response.Contents || [])) {
            allItems.push({
              fileKey: item.Key,
              fileUrl: `${publicBase}/${item.Key}`,
              size: item.Size,
              lastModified: item.LastModified,
              storageType: 'r2'
            });
          }
          continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
        } while (continuationToken && allItems.length < 1000);
        return sortAndLimit(allItems);
      } catch (err) {
        console.error('Cloudflare R2 list files error:', err);
        return [];
      }
    }

    // Local listing
    try {
      if (typeof fs.existsSync === 'function' && !fs.existsSync(LOCAL_UPLOADS_DIR)) return [];
      const files = fs.readdirSync(LOCAL_UPLOADS_DIR);
      return files.filter(file => !file.startsWith('.')).reduce((acc, file) => {
        const stats = fs.statSync(path.join(LOCAL_UPLOADS_DIR, file));
        if (stats.isFile()) {
          acc.push({
            fileKey: file,
            fileUrl: `/uploads/${file}`,
            size: stats.size,
            lastModified: stats.mtime,
            storageType: 'local'
          });
        }
        return acc;
      }, []);
    } catch (err) {
      return [];
    }
  }
}

const r2Client = new R2Client();
module.exports = r2Client;
