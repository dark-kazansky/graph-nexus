/**
 * Web worker for the slow graph measures (betweenness, closeness). Loads the
 * items it is sent, runs the measure, and posts progress then the result.
 */
import { createGraphEngine } from './graphEngine.js';

self.onmessage = async ({ data }) => {
  try {
    const engine = createGraphEngine(data.engineOptions);
    engine.load({ items: data.items });
    const result = await engine[data.method]({ ...data.opts, onProgress: progress => self.postMessage({ progress }) });
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
