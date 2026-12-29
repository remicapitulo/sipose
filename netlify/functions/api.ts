import serverless from 'serverless-http';

process.env.SIPOSE_SERVERLESS = 'true';

type ServerlessHandler = ReturnType<typeof serverless>;

interface NetlifyEvent {
  path?: string;
  rawUrl?: string;
  [key: string]: unknown;
}

let cachedPromise: Promise<{
  handler: ServerlessHandler;
  flushPendingTidbWrites: () => Promise<void>;
}> | null = null;

async function getHandlerBundle() {
  if (!cachedPromise) {
    cachedPromise = (async () => {
      const { createSiposeApiApp, flushPendingTidbWrites } = await import('../../server.ts');
      const app = await createSiposeApiApp({ mountFrontend: false });
      const handler = serverless(app, {
        binary: [
          'application/pdf',
          'application/octet-stream',
          'image/*',
          'application/vnd.*',
        ],
      });
      return { handler, flushPendingTidbWrites };
    })().catch((err) => {
      cachedPromise = null;
      throw err;
    });
  }
  return cachedPromise;
}

export async function handler(event: NetlifyEvent, context: Record<string, unknown>) {
  // Prevent AWS Lambda / Netlify from waiting on idle keep-alive MySQL sockets.
  if (context && typeof context === 'object') {
    context.callbackWaitsForEmptyEventLoop = false;
  }

  // Normalize Netlify redirect path so Express always receives "/api/..."
  const normalizedEvent: NetlifyEvent = { ...event };
  if (typeof normalizedEvent.path === 'string') {
    if (normalizedEvent.path.startsWith('/.netlify/functions/api')) {
      const suffix = normalizedEvent.path.slice('/.netlify/functions/api'.length);
      normalizedEvent.path = `/api${suffix.startsWith('/') ? suffix : suffix ? `/${suffix}` : ''}`;
    } else if (!normalizedEvent.path.startsWith('/api')) {
      normalizedEvent.path = `/api${normalizedEvent.path.startsWith('/') ? normalizedEvent.path : `/${normalizedEvent.path}`}`;
    }
  }

  const { handler: expressHandler, flushPendingTidbWrites } = await getHandlerBundle();
  const response = await expressHandler(normalizedEvent as never, context as never);

  // Ensure any queued TiDB Cloud writes commit before the serverless container freezes.
  await flushPendingTidbWrites().catch((err) => {
    console.error('[Netlify TiDB Flush Error]', err instanceof Error ? err.message : err);
  });

  return response;
}
