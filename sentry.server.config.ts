import * as Sentry from '@sentry/nextjs';
import { sentryBase } from '@/lib/sentry-options';

Sentry.init({ ...sentryBase });
