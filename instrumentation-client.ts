import * as Sentry from '@sentry/nextjs';
import { sentryBase } from '@/lib/sentry-options';

// Browser errors. No session replay: screens show investor and subscription data.
Sentry.init({ ...sentryBase });

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
