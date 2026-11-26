const { defineConfig } = require('vite');
const vue = require('@vitejs/plugin-vue');
const path = require('node:path');

const htmlShell = (scripts = ['/main.js'], styles = []) => `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ScreenDock</title>
${styles.map((file) => `  <link rel="stylesheet" href="/${file}" />`).join('\n')}
</head>
<body>
  <div id="app"></div>
${scripts.map((file) => `  <script type="module" src="${file.startsWith('/') ? file : `/${file}`}"></script>`).join('\n')}
</body>
</html>`;

function generatedHtmlPlugin() {
  return {
    name: 'screendock-generated-html',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url || '/', 'http://localhost').pathname;
        if (pathname !== '/') return next();
        try {
          const transformed = await server.transformIndexHtml(request.url || '/', htmlShell());
          response.statusCode = 200;
          response.setHeader('content-type', 'text/html; charset=utf-8');
          response.end(transformed);
        } catch (error) {
          next(error);
        }
      });
    },
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find((item) => item.type === 'chunk' && item.isEntry);
      const styles = Object.values(bundle)
        .filter((item) => item.type === 'asset' && item.fileName.endsWith('.css'))
        .map((item) => item.fileName);
      if (!entry) throw new Error('Unable to find the Vue entry chunk');
      this.emitFile({
        type: 'asset',
        fileName: 'index.html',
        source: htmlShell([entry.fileName], styles),
      });
    },
  };
}

module.exports = defineConfig({
  plugins: [vue(), generatedHtmlPlugin()],
  root: path.join(__dirname, 'src', 'renderer'),
  base: '/',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '^/api/': 'http://127.0.0.1:3210',
      '^/stream(?:/|$)': { target: 'ws://127.0.0.1:3210', ws: true },
    },
  },
  build: {
    outDir: path.join(__dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.join(__dirname, 'src', 'renderer', 'main.js'),
    },
  },
});
