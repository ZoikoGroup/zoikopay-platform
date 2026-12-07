import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export function signWebhook(raw: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string { return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`; }
export function verifyWebhook(raw: string, signature: string | undefined, secret: string, now = Math.floor(Date.now() / 1000)): boolean {
    const match = signature?.match(/^t=(\d{10}),v1=([a-f0-9]{64})$/);
    if (!match || Math.abs(now - Number(match[1])) > 300)
        return false;
    const expected = signWebhook(raw, secret, Number(match[1])).split('v1=')[1]!;
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(match[2]!, 'hex'));
}
export function seal(value: string, key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key))
        throw new Error('PILOT_DATA_KEY must contain 64 hexadecimal characters');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), ciphertext].map(v => v.toString('base64url')).join('.');
}
export function unseal(value: string, key: string): string {
    const [iv, tag, body] = value.split('.');
    if (!iv || !tag || !body)
        throw new Error('Invalid encrypted value');
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}
