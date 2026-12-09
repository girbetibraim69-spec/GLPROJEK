import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BLOCKED_FILES = new Set([
  '/server.js',
  '/server.test.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/firestore.rules',
  '/firestore.rules.test.ts',
  '/firebase-blueprint.json',
  '/eslint.config.mjs',
  '/security_spec.md',
  '/cloud-sync-core.test.js',
]);

export function createApp() {
  const app = express();

  app.use((req, res, next) => {
    if (BLOCKED_FILES.has(req.path) || req.path.startsWith('/.')) {
      return res.status(404).end();
    }
    next();
  });

  app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'ignore' }));

  app.get('/', (_req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
  });

  app.use((_req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
  });

  return app;
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isMainModule) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = '0.0.0.0';
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`GLPROJECT dev server running at http://${HOST}:${PORT}`);
  });
}
