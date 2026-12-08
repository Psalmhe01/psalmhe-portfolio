import {
  S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export function createR2({
  accountId = process.env.R2_ACCOUNT_ID,
  accessKeyId = process.env.R2_ACCESS_KEY_ID,
  secretAccessKey = process.env.R2_SECRET_ACCESS_KEY,
  endpoint = accountId && `https://${accountId}.r2.cloudflarestorage.com`,
} = {}) {
  if (!endpoint || !accessKeyId || !secretAccessKey) throw new Error("R2 credentials are missing.");
  const client = new S3Client({
    endpoint, forcePathStyle: true, region: "auto", credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });

  return {
    async authorizeUpload(bucket, key, type, size, expiresIn) {
      const headers = { "Content-Type": type, "If-None-Match": "*" };
      const url = await getSignedUrl(client, new PutObjectCommand({
        Bucket: bucket, Key: key, ContentType: type, ContentLength: size, IfNoneMatch: "*",
      }), { expiresIn, signableHeaders: new Set(["content-type", "content-length", "if-none-match"]) });
      return { url, headers };
    },
    signGet(bucket, key, expiresIn) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
    },
    async read(bucket, key, maxBytes) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (result.ContentLength === undefined || result.ContentLength > maxBytes) {
        result.Body.destroy();
        throw new Error("Stored object exceeds its allowed size.");
      }
      return { bytes: Buffer.from(await result.Body.transformToByteArray()), type: result.ContentType,
        metadata: result.Metadata, disposition: result.ContentDisposition };
    },
    head(bucket, key) {
      return client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    },
    write(bucket, key, bytes, { type, cacheControl, disposition, metadata } = {}) {
      return client.send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: bytes, ContentType: type, CacheControl: cacheControl,
        ContentDisposition: disposition, Metadata: metadata,
      }));
    },
    async remove(bucket, keys) {
      if (!keys.length) return;
      const { Errors } = await client.send(new DeleteObjectsCommand({
        Bucket: bucket, Delete: { Objects: keys.map(Key => ({ Key })), Quiet: true },
      }));
      if (Errors?.length) throw new Error("R2 did not confirm deletion for every object.");
    },
  };
}
