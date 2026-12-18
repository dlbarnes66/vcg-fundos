import * as Sentry from '@sentry/nextjs';
import { scrubUrl } from '@/lib/sentry-options';

// Sentry (when NEXT_PUBLIC_SENTRY_DSN is set) for the server and edge runtimes.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') await import('./sentry.server.config');
  if (process.env.NEXT_RUNTIME === 'edge') await import('./sentry.edge.config');
}

// Server errors go to Sentry with the query string and headers removed.
export function onRequestError(...args: Parameters<typeof Sentry.captureRequestError>) {
  const [err, request, context] = args;
  Sentry.captureRequestError(err, { ...request, path: scrubUrl(request.path) ?? '', headers: {} }, context);
}
