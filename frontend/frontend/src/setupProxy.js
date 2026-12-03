const { createProxyMiddleware } = require('http-proxy-middleware');

module.exports = function configureProxy(app) {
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
