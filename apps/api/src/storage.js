import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Where ticket files live.
 * @typedef {object} Storage
 * @property {(key: string, data: Buffer) => Promise<void>} put
 * @property {(key: string, fileName: string) => Promise<{ url: string } | { data: Buffer } | null>} download
 *   a short-lived link, or the file itself. Null if it does not exist, where that can be known.
 */

/** @returns {Storage} files in the project's .data folder, for local development */
export function createLocalStorage(folder = fileURLToPath(new URL('../../../.data/tickets', import.meta.url))) {
  return {
    async put(key, data) {
      const path = join(folder, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    },
    async download(key) {
      try {
        return { data: await readFile(join(folder, key)) };
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
  };
}

/** @returns {Storage} a private S3 bucket. Buyers get a link that works for one minute. */
export function createS3Storage({ bucket, region, client = new S3Client({ region }) }) {
  return {
    async put(key, data) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, ContentType: 'application/pdf' }));
    },
    async download(key, fileName) {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${fileName}"`,
      });
      return { url: await getSignedUrl(client, command, { expiresIn: 60 }) };
    },
  };
}

/** @returns {Storage} */
export const createStorage = ({ ticketsBucket, region }) =>
  ticketsBucket ? createS3Storage({ bucket: ticketsBucket, region }) : createLocalStorage();
