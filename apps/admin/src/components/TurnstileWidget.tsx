import { useEffect, useRef, useState } from 'react';

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_SCRIPT_ID = 'nrisa-cf-turnstile-script';

interface TurnstileRenderOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  retry?: 'auto' | 'never';
  'retry-interval'?: number;
  'refresh-expired'?: 'auto' | 'manual' | 'never';
  'refresh-timeout'?: 'auto' | 'manual' | 'never';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'timeout-callback'?: () => void;
  'error-callback'?: (errorCode?: string | number) => void;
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

function loadTurnstileApi(forceReload = false): Promise<CloudflareTurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (!forceReload && window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (!forceReload && turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<CloudflareTurnstileApi>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (forceReload && existing) {
      existing.remove();
    }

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

    const currentScript = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (currentScript) {
      currentScript.addEventListener('load', onReady, { once: true });
      currentScript.addEventListener('error', onFail, { once: true });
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
  const [status, setStatus] = useState<'loading' | 'ready' | 'verified' | 'error'>('loading');
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [manualReloadKey, setManualReloadKey] = useState(0);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setStatusDetail(null);
    onTokenChangeRef.current(null);

    loadTurnstileApi(manualReloadKey > 0)
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.replaceChildren();
        setStatus('ready');
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme: darkMode ? 'dark' : 'light',
          retry: 'auto',
          'retry-interval': 3000,
          'refresh-expired': 'auto',
          'refresh-timeout': 'auto',
          callback: (token: string) => {
            if (cancelled) return;
            setStatus('verified');
            setStatusDetail(null);
            onTokenChangeRef.current(token);
          },
          'expired-callback': () => {
            if (cancelled) return;
            setStatus('ready');
            setStatusDetail('Vérification expirée, renouvellement en cours…');
            onTokenChangeRef.current(null);
          },
          'timeout-callback': () => {
            if (cancelled) return;
            setStatus('error');
            setStatusDetail('Délai de vérification dépassé. Cliquez sur « Relancer ».');
            onTokenChangeRef.current(null);
          },
          'error-callback': (errorCode?: string | number) => {
            if (cancelled) return;
            const codeSuffix =
              errorCode !== undefined && String(errorCode).trim() !== ''
                ? ` (code ${String(errorCode).trim()})`
                : '';
            const msg = `La vérification anti-bot a échoué${codeSuffix}. Cliquez sur « Relancer » ou vérifiez votre connexion.`;
            setStatus('error');
            setStatusDetail(msg);
            onTokenChangeRef.current(null);
            onErrorRef.current?.(msg);
          },
        });
      })
      .catch(() => {
        if (cancelled) return;
        const msg =
          'Impossible de charger Cloudflare Turnstile. Vérifiez votre connexion ou bloqueur de publicités puis cliquez sur « Relancer ».';
        setStatus('error');
        setStatusDetail(msg);
        onTokenChangeRef.current(null);
        onErrorRef.current?.(msg);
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
  }, [siteKey, action, darkMode, manualReloadKey]);

  useEffect(() => {
    if (resetKey === 0) return;
    setStatus('ready');
    setStatusDetail(null);
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        setManualReloadKey((prev) => prev + 1);
      }
    }
  }, [resetKey]);

  function handleManualRetry() {
    setStatus('loading');
    setStatusDetail(null);
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {
        // Fallback : remonter complètement le widget
      }
    }
    setManualReloadKey((prev) => prev + 1);
  }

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
      {statusDetail && (
        <p
          style={{
            margin: 0,
            fontSize: 12,
            textAlign: 'center',
            color:
              status === 'error'
                ? 'var(--nrisa-danger, #c62828)'
                : 'var(--nrisa-text-secondary, #6b7280)',
          }}
        >
          {statusDetail}
        </p>
      )}
      {status !== 'verified' && (
        <button
          type="button"
          className="nrisa-link-btn"
          style={{ fontSize: 12 }}
          onClick={handleManualRetry}
        >
          Relancer la vérification anti-bot
        </button>
      )}
    </div>
  );
}
