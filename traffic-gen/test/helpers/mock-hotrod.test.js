import { test, expect } from 'vitest';
import { startMockHotrod } from './mock-hotrod.js';

test('mock hotrod returns 200 for valid customer, 500 for invalid', async () => {
  const hr = await startMockHotrod();
  try {
    const ok = await fetch(`${hr.url}/dispatch?customer=123`);
    expect(ok.status).toBe(200);

    const bad = await fetch(`${hr.url}/dispatch?customer=999`);
    expect(bad.status).toBe(500);

    expect(hr.requests).toHaveLength(2);
    expect(hr.requests[0].query.customer).toBe('123');
  } finally {
    await hr.close();
  }
});
