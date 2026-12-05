const { createProxyMiddleware } = require('http-proxy-middleware');
const configureHubIdentity = require('./hubIdentity.cjs');

module.exports = function configureProxy(app) {
  configureHubIdentity(app);
  app.use(createProxyMiddleware('/api/publishing/v1/devstream-reports', {
    target: `http://127.0.0.1:${process.env.DATASTREAM_DEVSTREAM_PORT || '5000'}`,
    changeOrigin: true,
  }));
  app.use(createProxyMiddleware('/api/publishing/v1', {
    target: `http://127.0.0.1:${process.env.DATASTREAM_PUBLISHING_PORT || '5175'}`,
    changeOrigin: true,
  }));
  // The local launcher keeps Devstream API calls on the Hub origin.
  if (process.env.DATASTREAM_DEVSTREAM_PORT) {
    app.use(createProxyMiddleware('/api', {
      target: `http://127.0.0.1:${process.env.DATASTREAM_DEVSTREAM_PORT}`,
      changeOrigin: true,
    }));
  }
};
