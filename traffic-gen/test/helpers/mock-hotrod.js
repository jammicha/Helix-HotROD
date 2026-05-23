// test/helpers/mock-hotrod.js
import http from 'node:http';

/**
 * Start a tiny mock that mimics hotrod's /dispatch behavior:
 *   - GET /dispatch?customer=<id>
 *   - valid customer ids return 200 with { Driver, ETA }
 *   - invalid ids return 500
 *   - request handling time configurable per-instance (default 0)
 *
 * Returns { url, requests, close, setLatency }.
 *   - requests: array of { url, query, headers } recorded per call
 *   - setLatency(ms): future calls wait this long before responding
 */
export async function startMockHotrod({ valid = [123, 567, 392, 731] } = {}) {
  const requests = [];
  let latencyMs = 0;
  let forceFail = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const entry = {
      url: req.url,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
    };
    requests.push(entry);

    const respond = () => {
      if (forceFail) {
        res.destroy(); // simulate ECONNRESET-ish
        return;
      }
      if (url.pathname !== '/dispatch') {
        res.writeHead(404).end('not found');
        return;
      }
      const customer = Number(url.searchParams.get('customer'));
      if (!valid.includes(customer)) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'customer not found' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ Driver: 'TEST-1A', ETA: 120000000000 }));
    };

    if (latencyMs > 0) setTimeout(respond, latencyMs);
    else respond();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setLatency: (ms) => { latencyMs = ms; },
    setForceFail: (v) => { forceFail = v; },
    close: () => new Promise((r) => server.close(r)),
  };
}
