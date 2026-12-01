import path from 'node:path';
import { LisBridgeApp } from './bridge.ts';
import { loadAppConfig, loadTestMappings } from './config.ts';
import { WebDashboardServer } from './web/server.ts';

async function main(): Promise<void> {
  const rootDir = process.cwd();
  const config = loadAppConfig(rootDir);
  const mappings = loadTestMappings(rootDir);
  const dbPath = process.env.BRIDGE_DB_PATH
    ? path.resolve(process.env.BRIDGE_DB_PATH)
    : path.join(rootDir, 'data', 'bridge.db');

  const app = new LisBridgeApp(config, mappings, dbPath);
  const web = new WebDashboardServer(app);

  await app.start();
  await web.start();

  console.log('=== LIS Bridge Patklin Aktif ===');
  console.log(`Dashboard Web : http://localhost:${config.web.port}`);
  console.log(`Target LIS    : ${app.forwarder.getActiveEndpointLabel()}`);
  for (const st of app.getStatuses()) {
    console.log(`- [${st.state.toUpperCase()}] ${st.name} (${st.driver}) -> ${st.endpoint}`);
  }

  const shutdown = async (): Promise<void> => {
    console.log('\nMematikan LIS Bridge...');
    await web.stop();
    await app.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Gagal menjalankan LIS Bridge:', err);
  process.exit(1);
});
