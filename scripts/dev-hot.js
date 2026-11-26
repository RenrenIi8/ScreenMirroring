const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const viteCli = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const electronCli = path.join(root, 'node_modules', 'electron', 'cli.js');
const children = [];
let shuttingDown = false;

function start(script, args, env = process.env) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  children.push(child);
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) shutdown(code || 1);
  });
  return child;
}

async function waitForVite(child) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Vite exited before becoming ready');
    try {
      const response = await fetch('http://127.0.0.1:5173');
      if (response.ok) return;
    } catch { /* Vite is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Timed out waiting for Vite on http://127.0.0.1:5173');
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exitCode = code;
}

process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

async function main() {
  const vite = start(viteCli, ['--host', '127.0.0.1', '--strictPort']);
  await waitForVite(vite);
  console.log('Vue hot reload: http://127.0.0.1:5173');
  start(electronCli, ['.'], { ...process.env, SCREENDOCK_DEV_SERVER: 'http://127.0.0.1:5173' });
}

main().catch((error) => {
  console.error(error.message);
  shutdown(1);
});
