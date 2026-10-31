import { pushHandlers } from '@/lib/push-routes';

export const runtime = 'nodejs';
export const POST = pushHandlers.subscribe;
export const DELETE = pushHandlers.unsubscribe;
