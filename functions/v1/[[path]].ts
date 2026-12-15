interface PagesProxyEnv {
  API_UPSTREAM_URL?: string;
}

interface PagesFunctionContext {
  request: Request;
  env: PagesProxyEnv;
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  const { request, env } = context;
  const upstream = (env.API_UPSTREAM_URL || '').trim().replace(/\/+$/, '');
  if (!upstream) {
    return new Response(
      JSON.stringify({
        error: {
          code: 'API_UPSTREAM_NOT_CONFIGURED',
          message:
            'Configurez la variable API_UPSTREAM_URL dans Cloudflare Pages (URL de votre Worker API NRISA).',
        },
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      },
    );
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = `${upstream}${incomingUrl.pathname}${incomingUrl.search}`;
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.delete('host');

  const upstreamRes = await fetch(targetUrl, {
    method: request.method,
    headers: forwardedHeaders,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual',
  });

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: upstreamRes.headers,
  });
}
