import 'dotenv/config';
import express from 'express';
import { handleApiRequest, type ApiIncomingMessage } from './routesHandler.ts';

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '96kb' }));
  app.use(express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '300kb' }));

  app.all('/api/*', (req, res) => {
    void handleApiRequest(req as unknown as ApiIncomingMessage, res);
  });

  return app;
}
