export const COOKIE_SESSION_TOKEN = '__cookie_session__';
const CSRF_COOKIE_NAME = 'nrisa_admin_csrf';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let memoryCsrfToken: string | null = null;

export function setAdminCsrfToken(token: string | null): void {
  memoryCsrfToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function readAdminCsrfToken(): string | null {
  if (typeof document !== 'undefined' && typeof document.cookie === 'string') {
    for (const part of document.cookie.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      if (name === CSRF_COOKIE_NAME) {
        const raw = part.slice(eq + 1).trim();
        if (raw) {
          try {
            return decodeURIComponent(raw);
          } catch {
            return raw;
          }
        }
      }
    }
  }
  return memoryCsrfToken;
}

function alignLocalDevLoopbackHost(input: RequestInfo | URL): RequestInfo | URL {
  if (typeof window === 'undefined') return input;
  const pageHost = window.location.hostname;
  if (typeof input === 'string') {
    try {
      const parsed = new URL(input);
      if (pageHost === 'localhost' || pageHost === '127.0.0.1') {
        if (
          (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
          parsed.hostname !== pageHost
        ) {
          parsed.hostname = pageHost;
          return parsed.toString();
        }
      } else if (parsed.hostname === '127.0.0.1' && parsed.port === '8787') {
        // En production/staging déployé sans VITE_API_URL, utiliser le proxy Same-Origin (/v1/...)
        return `${parsed.pathname}${parsed.search}`;
      }
    } catch {
      return input;
    }
  }
  return input;
}

/**
 * Wrapper fetch sécurisé pour l'interface Admin :
 * - Envoie systématiquement `credentials: 'include'` pour transmettre le cookie HttpOnly `nrisa_admin_session`.
 * - Aligne localhost / 127.0.0.1 en développement local pour rester Same-Site avec `SameSite=Strict`.
 * - Supprime tout en-tête Authorization factice (`__cookie_session__`) afin de ne jamais exposer de JWT côté JS.
 * - Ajoute automatiquement `X-CSRF-Token` sur les requêtes modificatrices (POST, PUT, PATCH, DELETE).
 */
export function adminFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);

  const authHeader = headers.get('Authorization')?.trim() ?? '';
  if (
    authHeader === `Bearer ${COOKIE_SESSION_TOKEN}` ||
    authHeader === 'Bearer' ||
    authHeader === 'Bearer '
  ) {
    headers.delete('Authorization');
  }

  if (MUTATING_METHODS.has(method) && !headers.has('X-CSRF-Token')) {
    const csrf = readAdminCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  return fetch(alignLocalDevLoopbackHost(input), {
    ...init,
    credentials: 'include',
    headers,
  });
}
