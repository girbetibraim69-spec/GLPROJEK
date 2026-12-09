import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.js';

test('Express static server serves index.html and blocks internal server files', async () => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    const html = await rootRes.text();
    assert.match(html, /GLPROJECT Studio Event & Visual Workspace/);

    const fallbackRes = await fetch(`${base}/nonexistent-route`);
    assert.equal(fallbackRes.status, 200);
    const fallbackHtml = await fallbackRes.text();
    assert.match(fallbackHtml, /GLPROJECT Studio Event & Visual Workspace/);

    const blockedRes = await fetch(`${base}/server.js`);
    assert.equal(blockedRes.status, 404);

    const pkgRes = await fetch(`${base}/package.json`);
    assert.equal(pkgRes.status, 404);

    const rulesRes = await fetch(`${base}/firestore.rules`);
    assert.equal(rulesRes.status, 404);

    const cfgRes = await fetch(`${base}/firebase-applet-config.json`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.ok(cfgJson.projectId && cfgJson.firestoreDatabaseId);

    const syncJsRes = await fetch(`${base}/cloud-sync.js`);
    assert.equal(syncJsRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
