/**
 * Encrypted backup container.
 *
 *   file  = MAGIC | u32 header length | header JSON | chunk*            (chunk = ciphertext of up to 1 MiB + 16-byte tag)
 *   plain = gzip( entry* end )
 *   entry = "E" u32 JSON{name} ("D" u32 bytes)* "Z"      end = "X" u32 JSON{files, bytes}
 *
 * Every file has its own AES-256-GCM key, derived with HKDF from the recovery key and a random salt in the header.
 * The chunk number and a "last chunk" flag are part of the nonce and the header is authenticated with every chunk, so
 * changed, reordered, truncated or extended files fail to decrypt. Nothing is written in clear text on the way.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";
import { Transform, type TransformCallback } from "stream";

const MAGIC = Buffer.from("SYNBKUP1", "latin1");
const CHUNK = 1024 * 1024;
const TAG = 16;
const MAX_HEADER = 64 * 1024;
const MAX_FRAME = 8 * 1024 * 1024;

export class BackupFormatError extends Error {}

// --- recovery key: 32 random bytes + 20-bit checksum, shown as 14 groups of 4 (Crockford base32, no I L O U) ---
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function toBase32(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits) out += B32[(value << (5 - bits)) & 31];
  return out;
}

const checksum = (key: Buffer) => toBase32(createHash("sha256").update("synapsas-recovery-key").update(key).digest()).slice(0, 4);

export const newRecoveryKey = () => randomBytes(32);
export const keyIdOf = (key: Buffer) => createHash("sha256").update("synapsas-backup-key-id").update(key).digest("hex").slice(0, 8);
export const formatRecoveryKey = (key: Buffer) => (toBase32(key) + checksum(key)).match(/.{4}/g)!.join("-");

/** Accepts any spacing and case, and the usual misreadings (O for 0, I or L for 1). Returns null when it is not a valid key. */
export function parseRecoveryKey(text: string): Buffer | null {
  const s = text.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (s.length !== 56) return null;
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.slice(0, 52)) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  const key = Buffer.from(out);
  return key.length === 32 && checksum(key) === s.slice(52) ? key : null;
}

// --- header ---
export interface BackupHeader { v: 1; keyId: string; salt: string; createdAt: string }

const fileKey = (master: Buffer, salt: string) => Buffer.from(hkdfSync("sha256", master, Buffer.from(salt, "base64"), "synapsas-backup-file-v1", 32));

function nonce(index: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  n.writeUInt32BE(index, 7);
  n[11] = last ? 1 : 0;
  return n;
}

/** Parses the header at the start of a file; null when more bytes are needed. */
export function readHeader(buf: Buffer): { header: BackupHeader; length: number } | null {
  if (buf.length < MAGIC.length + 4) return null;
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupFormatError("This is not a backup file of this system");
  const len = buf.readUInt32BE(MAGIC.length);
  if (len > MAX_HEADER) throw new BackupFormatError("The backup file header is damaged");
  const end = MAGIC.length + 4 + len;
  if (buf.length < end) return null;
  try {
    const header = JSON.parse(buf.subarray(MAGIC.length + 4, end).toString("utf8")) as BackupHeader;
    if (header.v !== 1 || !header.salt || !header.keyId) throw new Error();
    return { header, length: end };
  } catch {
    throw new BackupFormatError("The backup file header is damaged or from a newer version");
  }
}

export class EncryptStream extends Transform {
  private pending: Buffer[] = [];
  private size = 0;
  private index = 0;
  private key: Buffer;
  private aad: Buffer;

  constructor(master: Buffer) {
    super();
    const header: BackupHeader = { v: 1, keyId: keyIdOf(master), salt: randomBytes(32).toString("base64"), createdAt: new Date().toISOString() };
    const json = Buffer.from(JSON.stringify(header), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(json.length);
    const head = Buffer.concat([MAGIC, len, json]);
    this.key = fileKey(master, header.salt);
    this.aad = createHash("sha256").update(head).digest();
    this.push(head);
  }

  private seal(plain: Buffer, last: boolean) {
    const c = createCipheriv("aes-256-gcm", this.key, nonce(this.index++, last));
    c.setAAD(this.aad);
    this.push(Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]));
  }

  _transform(data: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.pending.push(data);
    this.size += data.length;
    if (this.size > CHUNK) {
      const all = Buffer.concat(this.pending);
      let o = 0;
      // strictly more than a chunk must remain, so the final chunk is always the one sealed in _flush
      while (all.length - o > CHUNK) { this.seal(all.subarray(o, o + CHUNK), false); o += CHUNK; }
      this.pending = [all.subarray(o)];
      this.size = all.length - o;
    }
    cb();
  }

  _flush(cb: TransformCallback) {
    this.seal(Buffer.concat(this.pending), true);
    cb();
  }
}

export class DecryptStream extends Transform {
  private pending: Buffer[] = [];
  private size = 0;
  private index = 0;
  private key: Buffer | null = null;
  private aad: Buffer = Buffer.alloc(0);

  /** `pick` returns the recovery key for a key id, or null when it is not known */
  constructor(private pick: (keyId: string) => Buffer | null) { super(); }

  private open(sealed: Buffer, last: boolean) {
    if (sealed.length < TAG) throw new BackupFormatError("The backup file is incomplete");
    const d = createDecipheriv("aes-256-gcm", this.key!, nonce(this.index++, last));
    d.setAAD(this.aad);
    d.setAuthTag(sealed.subarray(sealed.length - TAG));
    try {
      this.push(Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG)), d.final()]));
    } catch {
      throw new BackupFormatError("The backup file is damaged, incomplete or was changed after it was made");
    }
  }

  _transform(data: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    try {
      this.pending.push(data);
      this.size += data.length;
      if (!this.key || this.size > CHUNK + TAG) {
        let all = Buffer.concat(this.pending);
        if (!this.key) {
          const h = readHeader(all);
          if (!h) { this.pending = [all]; return cb(); }
          const master = this.pick(h.header.keyId);
          if (!master) throw new BackupFormatError(`This backup was made with another recovery key (${h.header.keyId})`);
          this.key = fileKey(master, h.header.salt);
          this.aad = createHash("sha256").update(all.subarray(0, h.length)).digest();
          all = all.subarray(h.length);
        }
        let o = 0;
        while (all.length - o > CHUNK + TAG) { this.open(all.subarray(o, o + CHUNK + TAG), false); o += CHUNK + TAG; }
        this.pending = [all.subarray(o)];
        this.size = all.length - o;
      }
      cb();
    } catch (e) { cb(e as Error); }
  }

  _flush(cb: TransformCallback) {
    try {
      if (!this.key) throw new BackupFormatError("The backup file is incomplete");
      this.open(Buffer.concat(this.pending), true);
      cb();
    } catch (e) { cb(e as Error); }
  }
}

// --- archive framing ---
export interface ArchiveEntry { name: string; body: AsyncIterable<Buffer> | Iterable<Buffer> }

const frame = (type: string, data?: Buffer) => {
  const head = Buffer.alloc(data ? 5 : 1);
  head.write(type, 0, "latin1");
  if (data) head.writeUInt32BE(data.length, 1);
  return head;
};

export async function* packArchive(entries: AsyncIterable<ArchiveEntry>): AsyncGenerator<Buffer> {
  let files = 0, bytes = 0;
  for await (const e of entries) {
    const meta = Buffer.from(JSON.stringify({ name: e.name }), "utf8");
    yield frame("E", meta);
    yield meta;
    for await (const raw of e.body) {
      for (let o = 0; o < raw.length; o += CHUNK) {
        const part = raw.subarray(o, o + CHUNK);
        yield frame("D", part);
        yield part;
        bytes += part.length;
      }
    }
    yield frame("Z");
    files++;
  }
  const end = Buffer.from(JSON.stringify({ files, bytes }), "utf8");
  yield frame("X", end);
  yield end;
}

/** Entry names come from inside an authenticated file, and are still never allowed to leave the target folder. */
export function safeEntryName(name: unknown): string {
  if (typeof name !== "string" || !name || name.length > 1000 || /[\0\\:]/.test(name) || name.startsWith("/") || name.split("/").some((p) => !p || p === "." || p === "..")) {
    throw new BackupFormatError("The backup contains an invalid file name");
  }
  return name;
}

/** Calls `onEntry` for each entry in order. The handler must read `body` to the end. Resolves with the totals. */
export async function unpackArchive(source: AsyncIterable<Buffer>, onEntry: (name: string, body: AsyncGenerator<Buffer>) => Promise<void>): Promise<{ files: number; bytes: number }> {
  const it = source[Symbol.asyncIterator]();
  let buf: Buffer = Buffer.alloc(0);
  const read = async (n: number): Promise<Buffer> => {
    if (buf.length < n) {
      const parts = [buf];
      let have = buf.length;
      while (have < n) {
        const r = await it.next();
        if (r.done) throw new BackupFormatError("The backup file is incomplete");
        parts.push(r.value);
        have += r.value.length;
      }
      buf = Buffer.concat(parts);
    }
    const out = buf.subarray(0, n);
    buf = buf.subarray(n);
    return out;
  };
  const sized = async () => {
    const n = (await read(4)).readUInt32BE(0);
    if (n > MAX_FRAME) throw new BackupFormatError("The backup file is damaged");
    return read(n);
  };
  let files = 0, bytes = 0;
  for (;;) {
    const type = (await read(1)).toString("latin1");
    if (type === "X") {
      const end = JSON.parse((await sized()).toString("utf8")) as { files: number; bytes: number };
      if (end.files !== files || end.bytes !== bytes) throw new BackupFormatError("The backup file is incomplete");
      // drain, so that the last chunk is authenticated before the caller trusts the content
      for (let r = await it.next(); !r.done; r = await it.next()) if (r.value.length) throw new BackupFormatError("The backup file has unexpected trailing data");
      return end;
    }
    if (type !== "E") throw new BackupFormatError("The backup file is damaged");
    const name = safeEntryName((JSON.parse((await sized()).toString("utf8")) as { name: unknown }).name);
    let open = true;
    const body = (async function* () {
      for (;;) {
        const t = (await read(1)).toString("latin1");
        if (t === "Z") { open = false; return; }
        if (t !== "D") throw new BackupFormatError("The backup file is damaged");
        const d = await sized();
        bytes += d.length;
        yield d;
      }
    })();
    await onEntry(name, body);
    if (open) for await (const skipped of body) void skipped;
    files++;
  }
}

// --- object names: sortable, and enough to describe a backup without opening it ---
export type BackupTrigger = "scheduled" | "manual" | "prerestore";
export interface BackupName { name: string; createdAt: Date; trigger: BackupTrigger; keyId: string }

export function backupName(slug: string, at: Date, trigger: BackupTrigger, keyId: string) {
  const ts = at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${slug.replace(/[^a-z0-9]/g, "") || "org"}_${ts}_${trigger}_${keyId}.synbackup`;
}

export function parseBackupName(name: string): BackupName | null {
  const m = /^[a-z0-9]+_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_(scheduled|manual|prerestore)_([0-9a-f]{8})\.synbackup$/.exec(name);
  if (!m) return null;
  return { name, createdAt: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])), trigger: m[7] as BackupTrigger, keyId: m[8] };
}
