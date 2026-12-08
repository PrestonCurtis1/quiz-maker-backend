const { parentPort, workerData } = require('worker_threads');

try {
  const matches = workerData.patterns.some(pattern => new RegExp(pattern).test(workerData.contents));
  parentPort.postMessage({ matches });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
