import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, chmodSync, lstatSync } from 'node:fs';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Store, type SessionData } from 'express-session';

/** Single-process local development store. Never stores plaintext credentials or browser tokens. */
export class LocalSessionStore extends Store {
  private readonly key: Buffer;
  private readonly queues = new Map<string, Promise<void>>();
  constructor(private readonly directory: string, secret: string, private readonly now = Date.now) {
    super();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Session directory must not be a symbolic link');
    chmodSync(directory, 0o700);
    const keyFile = join(directory, 'vault.key');
    try { writeFileSync(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (lstatSync(keyFile).isSymbolicLink()) throw new Error('Session key must not be a symbolic link');
    chmodSync(keyFile, 0o600);
    const privateKey = readFileSync(keyFile);
    if (privateKey.length !== 32) throw new Error('Invalid local session key');
    this.key = createHash('sha256').update(privateKey).update(secret).digest();
  }
  private path(sid: string) { return join(this.directory, createHash('sha256').update(sid).digest('hex') + '.session'); }
  private async remove(path: string) { await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  private async readSession(sid: string): Promise<SessionData | null> {
    const path = this.path(sid);
    let bytes: Buffer;
    try { bytes = await readFile(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(sid));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const record = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()) as { expiresAt: number; session: SessionData };
      if (!Number.isFinite(record.expiresAt) || record.expiresAt <= this.now()) { await this.remove(path); return null; }
      return record.session;
    } catch { await this.remove(path); return null; } // Corrupt/foreign sessions fail closed.
  }
  private enqueue(sid: string, operation: () => Promise<void>, callback?: (error?: unknown) => void) {
    const previous = this.queues.get(sid) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.queues.set(sid, next);
    void next.then(() => callback?.(), error => callback?.(error)).finally(() => { if (this.queues.get(sid) === next) this.queues.delete(sid); });
  }
  private async save(sid: string, session: SessionData) {
    const expiresAt = session.cookie.expires ? new Date(session.cookie.expires).getTime() : this.now() + (session.cookie.maxAge ?? 30 * 60 * 1000);
    if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) { await this.remove(this.path(sid)); return; }
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(sid));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({ expiresAt, session })), cipher.final()]);
    const path = this.path(sid), temp = path + '.' + randomBytes(8).toString('hex');
    try { await writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { flag: 'wx', mode: 0o600 }); await rename(temp, path); }
    finally { await this.remove(temp); }
  }
  override get(sid: string, callback: (error: unknown, session?: SessionData | null) => void) {
    void (this.queues.get(sid) ?? Promise.resolve()).catch(() => undefined).then(() => this.readSession(sid)).then(value => callback(null, value), callback);
  }
  override set(sid: string, session: SessionData, callback?: (error?: unknown) => void) { this.enqueue(sid, () => this.save(sid, session), callback); }
  override destroy(sid: string, callback?: (error?: unknown) => void) { this.enqueue(sid, () => this.remove(this.path(sid)), callback); }
  override touch(sid: string, session: SessionData, callback?: (error?: unknown) => void) {
    this.enqueue(sid, async () => { const stored = await this.readSession(sid); if (stored) await this.save(sid, { ...stored, cookie: session.cookie }); }, callback);
  }
}
