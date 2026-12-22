import handler from './.open-next/worker.js';
import { dispatchReminders } from './src/lib/push-dispatch.js';
import { readCredential } from './src/lib/instance-password.js';

export default {
  async fetch(request, env, ctx) {
    if (env.PASSWORD_SELF_SERVICE !== '1') return handler.fetch(request, env, ctx);
    // Keep the credential local to this request, including the login cookie signature.
    const record = await readCredential(env.DB);
    return handler.fetch(request, { ...env, INSTANCE_PASSWORD: record, INSTANCE_ORIGIN: new URL(request.url).origin }, ctx);
  },
  async scheduled(_event, env) {
    if (env.PASSWORD_SELF_SERVICE === '1') {
      env = { ...env, APP_PASSWORD: (await readCredential(env.DB)).revision };
    }
    const result = await dispatchReminders(env);
    // Counts only. Do not log device credentials or reminder contents.
    console.info('Reminder delivery', result);
  },
};

export * from './.open-next/worker.js';
