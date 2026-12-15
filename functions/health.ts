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
      JSON.stringify({ status: 'degraded', error: 'API_UPSTREAM_NOT_CONFIGURED' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const upstreamRes = await fetch(`${upstream}/health`, {
    method: request.method,
    redirect: 'manual',
  });
  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: upstreamRes.headers,
  });
}
