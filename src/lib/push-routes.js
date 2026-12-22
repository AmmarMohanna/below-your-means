import { getCloudflareContext } from '@opennextjs/cloudflare';
import { isAuthenticated } from './auth';
import { createPushHandlers } from './push-server';

export const pushHandlers = createPushHandlers({
  isAuthenticated,
  getEnvironment: () => {
    const { env } = getCloudflareContext();
    return {
      DB: env.DB,
      APP_PASSWORD: env.INSTANCE_PASSWORD?.revision || env.APP_PASSWORD || process.env.APP_PASSWORD,
      SESSION_SECRET: env.SESSION_SECRET || process.env.SESSION_SECRET,
      VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY || process.env.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: env.VAPID_SUBJECT || process.env.VAPID_SUBJECT,
    };
  },
});
