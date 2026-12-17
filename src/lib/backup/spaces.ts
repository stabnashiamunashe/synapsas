/** DigitalOcean Spaces (S3 API). Objects are private and already encrypted before they leave the server. */
import { createReadStream, createWriteStream } from "fs";
import { pipeline } from "stream/promises";
import type { Readable } from "stream";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { parseBackupName } from "./format";

export interface SpacesConfig { region: string; bucket: string; prefix: string; accessKey: string; secretKey: string }

/** BACKUP_S3_ENDPOINT is a server-side override for tests and other S3-compatible storage; it cannot be set in the page. */
export const spacesEndpoint = (region: string) => process.env.BACKUP_S3_ENDPOINT || `https://${region}.digitaloceanspaces.com`;

function client(c: SpacesConfig) {
  return new S3Client({
    endpoint: spacesEndpoint(c.region),
    region: "us-east-1", // Spaces ignores it, the data centre is in the host name
    credentials: { accessKeyId: c.accessKey, secretAccessKey: c.secretKey },
    forcePathStyle: !!process.env.BACKUP_S3_ENDPOINT,
    // Spaces does not implement the newer optional checksums the SDK adds by default
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 4,
  });
}
const keyOf = (c: SpacesConfig, name: string) => (c.prefix ? `${c.prefix}/${name}` : name);

/** Turns the provider's error codes into something an administrator can act on. */
export function explain(e: unknown): Error {
  const err = e as { name?: string; message?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  const status = err.$metadata?.httpStatusCode;
  const name = err.name || err.code || "";
  if (/InvalidAccessKeyId/.test(name)) return new Error("DigitalOcean does not know this access key. Check that it is a Spaces access key, not an API token.");
  if (/SignatureDoesNotMatch/.test(name)) return new Error("The secret key does not match the access key.");
  if (/NoSuchBucket/.test(name)) return new Error("There is no Space with this name in this region.");
  if (status === 403) return new Error("DigitalOcean refused access. The key needs read, write and delete rights on this Space, and the region and name must be right.");
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|TimeoutError|ECONNRESET/.test(`${name} ${err.code} ${err.message}`)) return new Error("DigitalOcean Spaces could not be reached from this server. Check the region and the internet connection.");
  return new Error(`DigitalOcean Spaces: ${err.message || name || "unknown error"}`);
}
const guarded = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f(); } catch (e) { throw explain(e); } };

/** Writes, reads, lists and deletes a tiny object: exactly the rights that backups need. */
export const testSpaces = (c: SpacesConfig) => guarded(async () => {
  const s3 = client(c);
  const Key = keyOf(c, `connection-test-${Date.now()}.txt`);
  await s3.send(new PutObjectCommand({ Bucket: c.bucket, Key, Body: "connection test", ContentType: "text/plain", ACL: "private" }));
  try {
    const back = await s3.send(new GetObjectCommand({ Bucket: c.bucket, Key }));
    if ((await back.Body!.transformToString()) !== "connection test") throw new Error("the test file came back changed");
    await s3.send(new ListObjectsV2Command({ Bucket: c.bucket, Prefix: keyOf(c, ""), MaxKeys: 1 }));
  } finally {
    await s3.send(new DeleteObjectCommand({ Bucket: c.bucket, Key }));
  }
});

export const uploadBackup = (c: SpacesConfig, name: string, file: string, size: number, sha256: string, progress: (sent: number) => void) => guarded(async () => {
  const s3 = client(c);
  const up = new Upload({
    client: s3, partSize: 16 * 1024 * 1024, queueSize: 2, leavePartsOnError: false,
    params: { Bucket: c.bucket, Key: keyOf(c, name), Body: createReadStream(/*turbopackIgnore: true*/ file), ContentType: "application/octet-stream", ACL: "private", Metadata: { sha256 } },
  });
  up.on("httpUploadProgress", (p) => progress(p.loaded || 0));
  await up.done();
  const head = await s3.send(new HeadObjectCommand({ Bucket: c.bucket, Key: keyOf(c, name) }));
  if (head.ContentLength !== size) throw new Error("the uploaded file has a different size from the original");
});

export const listBackups = (c: SpacesConfig) => guarded(async () => {
  const s3 = client(c);
  const out: { name: string; size: number }[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: c.bucket, Prefix: keyOf(c, ""), ContinuationToken: token }));
    for (const o of r.Contents || []) {
      const name = (o.Key || "").slice(keyOf(c, "").length);
      if (parseBackupName(name)) out.push({ name, size: o.Size || 0 });
    }
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
});

export const openBackup = (c: SpacesConfig, name: string) => guarded(async () => {
  const r = await client(c).send(new GetObjectCommand({ Bucket: c.bucket, Key: keyOf(c, name) }));
  return { body: r.Body as Readable, size: r.ContentLength || 0 };
});

export const downloadBackup = async (c: SpacesConfig, name: string, file: string, progress: (got: number, size: number) => void) => {
  const { body, size } = await openBackup(c, name);
  let got = 0;
  body.on("data", (d: Buffer) => { got += d.length; progress(got, size); });
  await guarded(() => pipeline(body, createWriteStream(/*turbopackIgnore: true*/ file, { mode: 0o600 })));
  if (size && got !== size) throw new Error("The download from DigitalOcean was cut short");
};

export const deleteBackup = (c: SpacesConfig, name: string) => guarded(async () => {
  await client(c).send(new DeleteObjectCommand({ Bucket: c.bucket, Key: keyOf(c, name) }));
});
