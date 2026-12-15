interface AdminWorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  API_UPSTREAM_URL?: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: AdminWorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    // Proxy Same-Origin pour les appels API (/v1/* et /health) afin de conserver
    // les cookies HttpOnly + SameSite=Strict fonctionnels sur *.workers.dev / *.pages.dev
    if (url.pathname.startsWith('/v1/') || url.pathname === '/health') {
      const upstream = (env.API_UPSTREAM_URL || '').trim().replace(/\/+$/, '');
      if (!upstream) {
        return new Response(
          JSON.stringify({
            error: {
              code: 'API_UPSTREAM_NOT_CONFIGURED',
              message:
                'Variable API_UPSTREAM_URL non configurée dans Cloudflare (URL de votre Worker API NRISA).',
            },
          }),
          {
            status: 503,
            headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS },
          },
        );
      }

      const targetUrl = `${upstream}${url.pathname}${url.search}`;
      const forwardedHeaders = new Headers(request.headers);
      forwardedHeaders.delete('host');

      const upstreamRes = await fetch(targetUrl, {
        method: request.method,
        headers: forwardedHeaders,
        body:
          request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      });
      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: upstreamRes.headers,
      });
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && !url.pathname.includes('.')) {
      const indexUrl = new URL('/index.html', url.origin);
      const spaRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
      return withSecurityHeaders(spaRes);
    }
    return withSecurityHeaders(assetRes);
  },
};
