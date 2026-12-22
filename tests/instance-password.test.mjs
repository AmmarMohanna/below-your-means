import assert from 'node:assert/strict';
import test from 'node:test';
import { changeCredential, makeCredential, matchesCredential, readCredential } from '../src/lib/instance-password.js';
import { createSessionValue, verifySessionValue } from '../src/lib/session.js';

const first = 'test-password-123';
const second = 'new-test-password-456';

test('password verification needs the correct instance secret and uses a fresh salt', async () => {
  const credential = await makeCredential(first, 'pepper');
  assert.notEqual(credential.verifier, (await makeCredential(first, 'pepper')).verifier);
  assert(!JSON.stringify(credential).includes(first));
  assert(await matchesCredential(first, credential, 'pepper'));
  assert(!await matchesCredential(first, credential, 'another'));
  assert(!await matchesCredential(second, credential, 'pepper'));
  await assert.rejects(readCredential({ prepare: () => ({ first: async () => null }) }));
});

test('password changes require the old password and reject stale updates', async () => {
  const record = await makeCredential(first, 'pepper');
  let saved = record;
  const DB = { prepare: () => ({ bind: (revision, salt, verifier, previous) => ({
    async run() {
      const changes = Number(previous === saved.revision);
      if (changes) saved = { revision, salt, verifier };
      return { meta: { changes } };
    },
  }) }) };
  const env = { DB, INSTANCE_PASSWORD: record, PASSWORD_PEPPER: 'pepper' };
  assert.equal((await changeCredential(env, second, first)).status, 403);
  assert.equal((await changeCredential(env, first, first)).status, 400);
  assert.equal((await changeCredential(env, first, 'short')).status, 400);
  assert.equal(saved, record);
  const result = await changeCredential(env, first, second);
  assert.equal(result.revision, saved.revision);
  assert.notEqual(record.revision, saved.revision);
  assert.equal((await changeCredential(env, first, second)).status, 409);
  assert(await matchesCredential(second, saved, 'pepper'));
  assert(!await matchesCredential(first, saved, 'pepper'));
});

test('password rotation invalidates all previous sessions', async (t) => {
  const old = process.env.SESSION_SECRET;
  t.after(() => {
    if (old === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = old;
  });
  process.env.SESSION_SECRET = 'test-only';
  const session = await createSessionValue('first-revision');
  assert(await verifySessionValue(session, 'first-revision'));
  assert(!await verifySessionValue(session, 'updated-revision'));
});
