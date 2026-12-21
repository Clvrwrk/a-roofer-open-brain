// PostHog product analytics for the Command Center: anonymous page views only (Pro Exteriors project in PostHog).
//
// What leaves the browser: the page path, the referrer's origin, browser and screen facts PostHog records
// by default. What never does: query strings, hashes, page text, form input, clicks (autocapture is off),
// session recordings, or who the user is (no identify; person profiles only for identified users, so none).
// It runs only on the production hosts below, loads PostHog as a separate chunk once the page is idle, and
// never loads PostHog's remote scripts, so a future CSP needs only the ingest host in connect-src.
export const POSTHOG_PROJECT_KEY = 'phc_uzV4xRJxjY5hN2zum3cKsW3CQ9RREFaqQYA6UMYXYakN';
export const POSTHOG_INGEST_ORIGIN = 'https://us.i.posthog.com';

type Props = Record<string, unknown>;

/** Strip the query string and hash from a URL, and keep only the origin of a cross-site referrer. */
export function scrubUrl(value: unknown, origin: string, keepPath = true): unknown {
  if (typeof value !== 'string' || !value) return value;
  try {
    const url = new URL(value, origin);
    if (!keepPath || url.origin !== origin) return url.origin;
    return url.origin + url.pathname;
  } catch {
    return undefined;
  }
}

/** Remove anything that could carry a name, email or search text from an event's properties. */
export function scrubProperties(properties: Props, origin: string): Props {
  const out: Props = { ...properties };
  for (const key of ['$current_url', '$referrer', '$initial_referrer', '$initial_current_url', '$prev_pageview_url']) {
    if (key in out) out[key] = scrubUrl(out[key], origin, !key.includes('referrer'));
  }
  for (const key of ['$pathname', '$prev_pageview_pathname']) {
    if (typeof out[key] === 'string') out[key] = String(out[key]).split(/[?#]/)[0];
  }
  for (const key of Object.keys(out)) {
    if (key.startsWith('utm_') || key.startsWith('$initial_utm_') || key === '$search_engine' || key.endsWith('_query')) delete out[key];
  }
  return out;
}

export function analyticsEnabled(hostname: string | undefined, hosts: readonly string[], production: boolean): boolean {
  return production && !!hostname && hosts.includes(hostname);
}

export function startProductAnalytics(hosts: readonly string[], app: string): void {
  if (typeof window === 'undefined' || !analyticsEnabled(window.location?.hostname, hosts, import.meta.env.PROD)) return;
  const origin = window.location.origin;
  const start = () => {
    import('posthog-js').then(({ default: posthog }) => {
      posthog.init(POSTHOG_PROJECT_KEY, {
        api_host: POSTHOG_INGEST_ORIGIN,
        person_profiles: 'identified_only',
        capture_pageview: 'history_change',
        capture_pageleave: true,
        autocapture: false,
        capture_dead_clicks: false,
        rageclick: false,
        capture_heatmaps: false,
        capture_performance: false,
        capture_exceptions: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        mask_all_text: true,
        mask_all_element_attributes: true,
        save_referrer: false,
        before_send: event => event ? { ...event, properties: scrubProperties(event.properties ?? {}, origin) } : event,
      });
      posthog.register({ app });
    }).catch(() => undefined);
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
  if (document.readyState === 'complete') (idle ?? setTimeout)(start);
  else window.addEventListener('load', () => (idle ?? setTimeout)(start), { once: true });
}
