import { handleApiRequest, type ApiIncomingMessage } from '../server/routesHandler.ts';
import type { ServerResponse } from 'node:http';

export default async function handler(
  req: ApiIncomingMessage,
  res: ServerResponse
): Promise<void> {
  await handleApiRequest(req, res);
}
