import { useEffect, useRef, useState } from 'react';

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_SCRIPT_ID = 'nrisa-cf-turnstile-script';

interface TurnstileRenderOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}

interface CloudflareTurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: CloudflareTurnstileApi;
  }
}

let turnstileScriptPromise: Promise<CloudflareTurnstileApi> | null = null;

function loadTurnstileApi(): Promise<CloudflareTurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<CloudflareTurnstileApi>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    const onReady = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        reject(new Error('Cloudflare Turnstile API unavailable'));
      }
    };
    const onFail = () => {
      turnstileScriptPromise = null;
      reject(new Error('Impossible de charger la vérification Cloudflare Turnstile.'));
    };

    if (existing) {
      existing.addEventListener('load', onReady, { once: true });
      existing.addEventListener('error', onFail, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', onReady, { once: true });
    script.addEventListener('error', onFail, { once: true });
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

export interface TurnstileWidgetProps {
  siteKey: string;
  darkMode?: boolean;
  action?: string;
  resetKey?: number;
  onTokenChange: (token: string | null) => void;
  onError?: (message: string) => void;
}

export function TurnstileWidget({
  siteKey,
  darkMode = false,
  action = 'admin_login',
  resetKey = 0,
  onTokenChange,
  onError,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  const onErrorRef = useRef(onError);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    onTokenChangeRef.current(null);

    loadTurnstileApi()
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme: darkMode ? 'dark' : 'light',
          callback: (token: string) => {
            onTokenChangeRef.current(token);
          },
          'expired-callback': () => {
            onTokenChangeRef.current(null);
          },
          'error-callback': () => {
            onTokenChangeRef.current(null);
            onErrorRef.current?.(
              'La vérification anti-bot a échoué. Veuillez réessayer.',
            );
          },
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
        onTokenChangeRef.current(null);
        onErrorRef.current?.(
          'Impossible de charger la vérification anti-bot Cloudflare Turnstile.',
        );
      });

    return () => {
      cancelled = true;
      const widgetId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // Widget déjà démonté
        }
      }
    };
  }, [siteKey, action, darkMode]);

  useEffect(() => {
    if (resetKey === 0) return;
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Ignorer si le widget est en cours de montage
      }
    }
  }, [resetKey]);

  return (
    <div
      style={{
        display: 'grid',
        justifyItems: 'center',
        gap: 6,
        minHeight: 68,
      }}
    >
      <div ref={containerRef} data-testid="turnstile-widget" />
      {loadFailed && (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--nrisa-danger, #c62828)' }}>
          Vérification de sécurité indisponible. Rechargez la page.
        </p>
      )}
    </div>
  );
}
