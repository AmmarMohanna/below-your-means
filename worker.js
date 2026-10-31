import handler from './.open-next/worker.js';
import { dispatchReminders } from './src/lib/push-dispatch.js';

export default {
  fetch: handler.fetch,
  async scheduled(_event, env) {
    const result = await dispatchReminders(env);
    // Counts only. Do not log device credentials or reminder contents.
    console.info('Reminder delivery', result);
  },
};

export * from './.open-next/worker.js';
