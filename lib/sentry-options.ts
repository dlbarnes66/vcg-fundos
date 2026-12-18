import type { ErrorEvent } from '@sentry/nextjs';

// Shared Sentry settings for the browser, server and edge.
// No DSN set → Sentry stays off (safe for local dev and previews).
//
// Vercel settings:
//   NEXT_PUBLIC_SENTRY_DSN          from Sentry → Project Settings → Client Keys (DSN)
//   SENTRY_AUTH_TOKEN               optional, for readable stack traces (source maps)
//   SENTRY_ORG / SENTRY_PROJECT     your Sentry org and project slugs (needed with the token)

// Sign-in links and other URLs can carry one-time tokens in the query string.
export function scrubUrl(url: string | undefined) {
  return url?.replace(/\?.*$/, '');
}

// FundOS holds investor identities, subscriptions and accreditation data:
// send errors, never personal data.
export function beforeSend(event: ErrorEvent): ErrorEvent | null {
  if (event.request) {
    event.request.url = scrubUrl(event.request.url);
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.data;
    delete event.request.query_string;
  }
  if (event.transaction) event.transaction = scrubUrl(event.transaction);
  delete event.user;
  return event;
}

export const sentryBase = {
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
  tracesSampleRate: 0.1,
  dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
  beforeSend,
};
