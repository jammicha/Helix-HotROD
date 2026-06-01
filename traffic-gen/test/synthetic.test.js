import { test, expect, describe } from 'vitest';
import { syntheticAttributes } from '../src/synthetic.js';

const VALID_TIERS = ['bronze', 'silver', 'gold'];
const VALID_REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1'];
const VALID_DEVICES = ['mobile', 'desktop', 'tablet'];

describe('syntheticAttributes', () => {
  test('returns the 6 expected keys', () => {
    const a = syntheticAttributes();
    expect(Object.keys(a).sort()).toEqual(['device.type', 'geo.region', 'order.value', 'session.id', 'user.is_vip', 'user.tier']);
  });

  test('user.is_vip is true only for gold tier, and order.value maps appropriately', () => {
    for (let i = 0; i < 200; i++) {
      const a = syntheticAttributes();
      if (a['user.tier'] === 'gold') {
        expect(a['user.is_vip']).toBe(true);
        expect(a['order.value']).toBeGreaterThanOrEqual(100);
        expect(a['order.value']).toBeLessThanOrEqual(500);
      } else {
        expect(a['user.is_vip']).toBe(false);
        expect(a['order.value']).toBeGreaterThanOrEqual(10);
        expect(a['order.value']).toBeLessThanOrEqual(100);
      }
    }
  });

  test('user.tier is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_TIERS).toContain(syntheticAttributes()['user.tier']);
    }
  });

  test('geo.region is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_REGIONS).toContain(syntheticAttributes()['geo.region']);
    }
  });

  test('device.type is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_DEVICES).toContain(syntheticAttributes()['device.type']);
    }
  });

  test('session.id is unique per call (ULID)', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) seen.add(syntheticAttributes()['session.id']);
    expect(seen.size).toBe(200);
  });

  test('user.tier distribution roughly matches 60/30/10', () => {
    const counts = { bronze: 0, silver: 0, gold: 0 };
    const n = 5000;
    for (let i = 0; i < n; i++) counts[syntheticAttributes()['user.tier']]++;
    expect(counts.bronze / n).toBeGreaterThan(0.55);
    expect(counts.bronze / n).toBeLessThan(0.65);
    expect(counts.silver / n).toBeGreaterThan(0.25);
    expect(counts.silver / n).toBeLessThan(0.35);
    expect(counts.gold / n).toBeGreaterThan(0.05);
    expect(counts.gold / n).toBeLessThan(0.15);
  });
});
