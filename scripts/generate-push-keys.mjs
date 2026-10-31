import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const output = process.argv[2];
if (!output || !isAbsolute(output)) {
  console.error('Usage: node scripts/generate-push-keys.mjs /absolute/private/output.json');
  process.exit(1);
}
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const key = privateKey.export({ format: 'jwk' });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(key.x, 'base64url'), Buffer.from(key.y, 'base64url')]).toString('base64url');
// Exclusive creation prevents accidental key rotation. No keys go to stdout.
writeFileSync(output, `${JSON.stringify({
  VAPID_PUBLIC_KEY: publicKey,
  VAPID_PRIVATE_KEY: key.d,
  VAPID_SUBJECT: 'mailto:mohannaammar@gmail.com',
}, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
console.log('Push keys saved. Keep this file private and outside the repository.');
