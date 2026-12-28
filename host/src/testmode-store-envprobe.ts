// Test only (testmode-store, the Windows environment check): a utility process started exactly as a plugin's database process is (storeProcEnv(), the plugin's db directory as working
// directory) that reports the keys of its environment and its working directory, because Windows has no /proc to read them from outside. It is not part of the product flow.
import path from 'node:path';

const parent = (process as unknown as { parentPort?: { postMessage(m: unknown): void } }).parentPort;
parent?.postMessage({ keys: Object.keys(process.env).sort(), cwd: path.resolve(process.cwd()) });
