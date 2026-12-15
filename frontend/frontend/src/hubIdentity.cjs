const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const express = require('express');

const sessionPath = '/api/publishing/v1/test-session';
const repository = path.resolve(__dirname, '../../..');
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

module.exports = function configureHubIdentity(app) {
  const privateRoot = process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'share');
  const settings = process.env.DATASTREAM_ACCOUNT_SETTINGS || path.join(privateRoot, 'Datastream', 'PublishingPortal', 'test-accounts.json');
  const bundledPython = path.join(repository, 'backend', 'venv', 'Scripts', 'python.exe');
  const python = process.env.DATASTREAM_IDENTITY_PYTHON || (existsSync(bundledPython) ? bundledPython : 'python');

  app.all(sessionPath, express.json({ limit: '1kb' }), (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!loopback.has(req.socket.remoteAddress) || !localHost.test(req.headers.host || '')) {
      return res.status(403).json({ code: 'test_login_forbidden', error: 'Test sign-in requires a local Datastream request.' });
    }
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) return res.sendStatus(405);
    const input = {
      method: req.method,
      headers: {
        Cookie: req.get('cookie') || '',
        'Content-Type': req.get('content-type') || '',
        'X-Datastream-CSRF': req.get('x-datastream-csrf') || '',
        'X-Datastream-Test-Login': req.get('x-datastream-test-login') || '',
      },
      body: req.method === 'POST' ? JSON.stringify(req.body || {}) : '',
    };
    const unavailable = () => res.status(503).json({ code: 'hub_identity_unavailable',
      error: 'The Hub could not load local accounts. Check the Datastream Python environment and try again.' });
    const worker = execFile(python, ['-m', 'backend.datastream_accounts', settings], {
      cwd: repository, windowsHide: true, timeout: 8000, maxBuffer: 32 * 1024,
    }, (error, stdout) => {
      if (res.destroyed) return;
      let reply;
      try { reply = error ? null : JSON.parse(stdout); } catch { return unavailable(); }
      if (!reply || !Number.isInteger(reply.status)) return unavailable();
      if (reply.cookies?.length) res.set('Set-Cookie', reply.cookies);
      if (reply.status === 204) return res.status(204).end();
      return res.status(reply.status).json(reply.body);
    });
    worker.stdin.on('error', () => {});
    worker.stdin.end(JSON.stringify(input));
  });
};
