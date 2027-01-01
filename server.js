import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import publicRoutes from './server/routes/public.js';
import adminRoutes from './server/routes/admin.js';
import { StorageValidationError } from './server/storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Admin routes (Firebase Auth ID token + verified email allowlist)
  app.use('/api/admin', adminRoutes);

  // Public / shared read + tenant portal + protected file streaming + tenant receipt upload
  app.use('/api', publicRoutes);

  // Catch-all 404 for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error handler for API & body parser errors
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    if (err?.type === 'entity.too.large') {
      return res.status(413).json({
        error: 'Request payload is too large (max 2 MB). Please compress your file and retry.',
        code: 'PAYLOAD_TOO_LARGE',
      });
    }

    if (err instanceof StorageValidationError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
      });
    }

    if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        error: err.message || 'Invalid request.',
      });
    }

    console.error(`[server] Unhandled error on ${req.method} ${req.originalUrl}:`, err);
    return res.status(500).json({
      error: 'An unexpected server error occurred. Please try again.',
    });
  });

  // Serve built Vite SPA static assets
  app.use(
    express.static(distDir, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        const base = path.basename(filePath);
        if (base === 'sw.js' || base === 'manifest.json') {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    }),
  );

  // Express 4 SPA fallback for all non-/api routes
  app.get('*', (_req, res) => {
    if (fs.existsSync(indexHtmlPath)) {
      return res.sendFile(indexHtmlPath);
    }
    return res.status(404).send('Frontend build not found. Run `npm run build` first.');
  });

  return app;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  const PORT = Number(process.env.PORT) || 8080;
  const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const app = createApp();

  app.listen(PORT, HOST, () => {
    console.log(`House Ledger server listening on http://localhost:${PORT}`);
  });
}
