// test/scenarios.test.js
import { test, expect, describe } from 'vitest';
import { scenarios, getScenario, SCENARIO_IDS } from '../src/scenarios.js';

const VALID_IDS = [123, 567, 392, 731];

describe('scenarios catalog', () => {
  test('exports the documented scenarios', () => {
    expect(SCENARIO_IDS).toEqual([
      'baseline',
      'error_storm',
      'flaky_downstream',
      'black_friday',
      'route_saturation',
      'mixed_load',
      'cascading_failure',
      'error_zoo',
    ]);
  });

  test('every scenario has required shape', () => {
    for (const id of SCENARIO_IDS) {
      const s = getScenario(id);
      expect(s.id).toBe(id);
      expect(typeof s.name).toBe('string');
      expect(typeof s.description).toBe('string');
      expect(['burst', 'sustained', 'ramp']).toContain(s.mode);
      expect(typeof s.defaults).toBe('object');
      expect(typeof s.nextCall).toBe('function');
    }
  });

  test('getScenario throws on unknown id', () => {
    expect(() => getScenario('nope')).toThrow(/unknown scenario/i);
  });
});

describe('nextCall — customer-id strategy', () => {
  test('baseline returns only valid customer ids', () => {
    const s = getScenario('baseline');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).toContain(s.nextCall(i).customerId);
    }
  });

  test('error_storm returns only invalid ids', () => {
    const s = getScenario('error_storm');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).not.toContain(s.nextCall(i).customerId);
    }
  });

  test('flaky_downstream returns valid ids (same pool as baseline)', () => {
    const s = getScenario('flaky_downstream');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).toContain(s.nextCall(i).customerId);
    }
  });

  test('black_friday pins to ONE customer id for the whole run', () => {
    const s = getScenario('black_friday');
    const first = s.nextCall(0, { runSeed: 'abc' }).customerId;
    for (let i = 0; i < 20; i++) {
      expect(s.nextCall(i, { runSeed: 'abc' }).customerId).toBe(first);
    }
    expect(VALID_IDS).toContain(first);
  });

  test('route_saturation varies the customer id', () => {
    const s = getScenario('route_saturation');
    const seen = new Set();
    for (let i = 0; i < 50; i++) seen.add(s.nextCall(i).customerId);
    expect(seen.size).toBeGreaterThan(1);
    for (const id of seen) expect(VALID_IDS).toContain(id);
  });

  test('mixed_load weighted: ~85% valid, ~10% invalid, ~5% saturation pool', () => {
    const s = getScenario('mixed_load');
    let valid = 0, invalid = 0;
    for (let i = 0; i < 2000; i++) {
      const id = s.nextCall(i).customerId;
      if (VALID_IDS.includes(id)) valid++; else invalid++;
    }
    expect(valid / 2000).toBeGreaterThan(0.85);
    expect(valid / 2000).toBeLessThan(0.95);
    expect(invalid / 2000).toBeGreaterThan(0.05);
    expect(invalid / 2000).toBeLessThan(0.15);
  });

  test('error_zoo cycles through every fault flag and mixes customer ids', () => {
    const s = getScenario('error_zoo');
    const flags = new Set();
    let invalid = 0;
    for (let i = 0; i < 4000; i++) {
      const call = s.nextCall(i);
      for (const key of Object.keys(call.baggage || {})) flags.add(key);
      if (!VALID_IDS.includes(call.customerId)) invalid++;
    }

    expect([...flags].sort()).toEqual([
      'chaos.db_timeout',
      'chaos.driver_corrupt',
      'chaos.lock_timeout',
      'chaos.no_drivers',
      'chaos.pool_exhausted',
      'tg.cascade',
    ]);
    // ~12% invalid ids (CustomerNotFoundError), the rest valid.
    expect(invalid).toBeGreaterThan(300);
    expect(invalid).toBeLessThan(600);
  });

  test('cascading_failure uses varied valid ids', () => {
    const s = getScenario('cascading_failure');
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const id = s.nextCall(i).customerId;
      expect(VALID_IDS).toContain(id);
      seen.add(id);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('defaults', () => {
  test('baseline has sustained defaults', () => {
    expect(getScenario('baseline').defaults.sustained).toEqual({ rps: 2, duration: 'forever', delay: 0, errorRate: 0 });
  });

  test('black_friday burst defaults: high concurrency, single customer', () => {
    expect(getScenario('black_friday').defaults.burst).toEqual({ count: 10, concurrency: 10, delay: 0, errorRate: 0 });
  });

  test('route_saturation burst defaults: high concurrency, count >= 30', () => {
    const d = getScenario('route_saturation').defaults.burst;
    expect(d.count).toBeGreaterThanOrEqual(30);
    expect(d.concurrency).toBeGreaterThanOrEqual(30);
  });

  test('cascading_failure ramp defaults', () => {
    const d = getScenario('cascading_failure').defaults.ramp;
    expect(d.baseRps).toBe(1);
    expect(d.maxRps).toBe(50);
    expect(d.rampDuration).toBe(60);
  });
});
