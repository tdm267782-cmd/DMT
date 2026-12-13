import { handleApiRequest, type ApiIncomingMessage } from '../server/routesHandler.ts';
import type { ServerResponse } from 'node:http';

export default async function handler(
  req: ApiIncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    await handleApiRequest(req, res);
  } catch (err) {
    console.error('[api/index] Unhandled API error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        JSON.stringify({
          error:
            err instanceof Error
              ? `Server error: ${err.message}`
              : 'Internal server error.',
        })
      );
    }
  }
}
