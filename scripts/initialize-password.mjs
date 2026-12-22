import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { makeCredential } from '../src/lib/instance-password.js';

// Run once per NEW database after generating its push keys. Never print secrets.
const [keys, sql, login] = process.argv.slice(2);
if (![keys, sql, login].every(p => p && isAbsolute(p))) {
  throw new Error('Provide absolute paths for private push keys, setup SQL and initial password.');
}
const secrets = JSON.parse(readFileSync(keys, 'utf8'));
if (!secrets.VAPID_PRIVATE_KEY || secrets.SESSION_SECRET || secrets.PASSWORD_PEPPER) {
  throw new Error('Expected fresh push keys.');
}
const generate = () => randomBytes(32).toString('base64url');
secrets.PASSWORD_PEPPER = generate();
secrets.SESSION_SECRET = generate();
const password = generate();
const { revision, salt, verifier } = await makeCredential(password, secrets.PASSWORD_PEPPER);
const options = { flag: 'wx', mode: 0o600 };
writeFileSync(login, password + '\n', options);
writeFileSync(sql, `INSERT INTO instance_password(id, revision, salt, verifier) VALUES(1, '${revision}', '${salt}', '${verifier}');\n`, options);
writeFileSync(keys + '.secrets.json', JSON.stringify(secrets) + '\n', options);
