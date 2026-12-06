import { createApp } from './app.js';

const app = createApp();

app.server.listen(app.config.port, app.config.host, () => {
  console.log(
    JSON.stringify({
      event: 'server_started',
      url: `http://${app.config.host}:${app.config.port}`,
      docs: `http://${app.config.host}:${app.config.port}/docs`,
      openapi: `http://${app.config.host}:${app.config.port}/openapi.json`,
      dbPath: app.config.dbPath,
    })
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
