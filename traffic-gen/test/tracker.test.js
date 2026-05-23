// test/tracker.test.js
import { test, expect, describe, beforeEach } from 'vitest';
import { createTracker } from '../src/tracker.js';

describe('tracker — in-flight cap', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 5 }); });

  test('starts at 0', () => {
    expect(t.inFlight()).toBe(0);
  });

  test('reserve increments and returns true when room', () => {
    expect(t.reserve(3)).toBe(true);
    expect(t.inFlight()).toBe(3);
  });

  test('reserve refuses when it would exceed cap', () => {
    t.reserve(4);
    expect(t.reserve(2)).toBe(false);
    expect(t.inFlight()).toBe(4); // unchanged
  });

  test('release decrements and floors at 0', () => {
    t.reserve(3);
    t.release(2);
    expect(t.inFlight()).toBe(1);
    t.release(5);
    expect(t.inFlight()).toBe(0);
  });

  test('canReserve(n) returns whether n would fit without mutating', () => {
    t.reserve(3);
    expect(t.canReserve(2)).toBe(true);
    expect(t.canReserve(3)).toBe(false);
    expect(t.inFlight()).toBe(3);
  });
});

describe('tracker — scenario state', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 100 }); });

  test('isActive defaults to false', () => {
    expect(t.isActive('happy_path')).toBe(false);
  });

  test('markStart / markStop flip the flag', () => {
    t.markStart('error_storm', { runId: '01HXX', mode: 'sustained' });
    expect(t.isActive('error_storm')).toBe(true);
    expect(t.scenarioState('error_storm').runId).toBe('01HXX');
    t.markStop('error_storm');
    expect(t.isActive('error_storm')).toBe(false);
  });

  test('all() returns map of every known scenario state', () => {
    t.markStart('a', { runId: '1', mode: 'sustained' });
    t.markStart('b', { runId: '2', mode: 'burst' });
    const state = t.all();
    expect(state.a.active).toBe(true);
    expect(state.b.active).toBe(true);
  });
});

describe('tracker — history ring buffer', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 100, historyLimit: 5 }); });

  test('records runs in order', () => {
    t.recordRun({ runId: '1', scenarioId: 'happy_path' });
    t.recordRun({ runId: '2', scenarioId: 'error_storm' });
    expect(t.history().map((r) => r.runId)).toEqual(['1', '2']);
  });

  test('evicts oldest beyond limit', () => {
    for (let i = 1; i <= 7; i++) t.recordRun({ runId: String(i), scenarioId: 'happy_path' });
    expect(t.history().map((r) => r.runId)).toEqual(['3', '4', '5', '6', '7']);
  });

  test('historyFor filters by scenarioId', () => {
    t.recordRun({ runId: '1', scenarioId: 'happy_path' });
    t.recordRun({ runId: '2', scenarioId: 'error_storm' });
    t.recordRun({ runId: '3', scenarioId: 'happy_path' });
    expect(t.historyFor('happy_path').map((r) => r.runId)).toEqual(['1', '3']);
  });
});
