// test/exporters.test.js
import { describe, test, expect } from 'vitest';
import {
  parseHelixCollectorConfig,
  updateExporterInYaml,
  updateExporterSignalsInYaml,
  upsertExporterInYaml,
  deleteExporterInYaml,
  sanitizeExporterForClient,
} from '../src/exporters.js';

const SAMPLE_YAML = `processors:
  filter/no_traffic_gen_to_helix:
    error_mode: ignore

exporters:
  otlphttp/bmchelix:
    endpoint: https://helixdemoash4114-itom-demo.onbmc.com
    headers:
      X-Api-Key: 111111111::TESTKEYIDONE000000000000000::secret1
      X-Source: HotRod
  otlphttp/bmchelix2:
    endpoint: https://demotenant-neodev4.demos.neo.onbmc.com # comment
    headers:
      X-Source: helix-hotrod
      X-Api-Key: 222222222::TESTKEYIDTWO000000000000000::secret2 # ENTER_YOUR_API_KEY_HERE

service:
  pipelines:
    traces/helix:
      receivers: [otlp]
      processors: [batch]
      exporters: [debug, otlphttp/bmchelix, otlphttp/bmchelix2]
    metrics:
      # keep prometheus comment
      exporters: [prometheus, debug, otlphttp/bmchelix]
    logs:
      exporters: [debug, otlphttp/bmchelix, otlphttp/bmchelix2]
`;

describe('Helix exporter config parser & updater', () => {
  test('parses exporters, tenant IDs, signals, and strips secrets for client', () => {
    const { exporters } = parseHelixCollectorConfig(SAMPLE_YAML);
    expect(exporters).toHaveLength(2);

    const first = sanitizeExporterForClient(exporters[0]);
    expect(first).toEqual({
      id: 'otlphttp/bmchelix',
      name: 'bmchelix',
      type: 'otlphttp',
      endpoint: 'https://helixdemoash4114-itom-demo.onbmc.com',
      host: 'helixdemoash4114-itom-demo.onbmc.com',
      source: 'HotRod',
      tenant_id: '111111111',
      key_preview: 'TEST…0000',
      configured: true,
      enabled: true,
      signals: ['traces', 'metrics', 'logs'],
      pipelines: ['traces/helix', 'metrics', 'logs'],
      sending_queue: { enabled: true, num_consumers: 2, queue_size: 1000 },
    });
    expect(first._apiKey).toBeUndefined();

    const second = sanitizeExporterForClient(exporters[1]);
    expect(second.tenant_id).toBe('222222222');
    expect(second.signals).toEqual(['traces', 'logs']);
    expect(second.enabled).toBe(true);
  });

  test('toggles an exporter off and back on while preserving comments and base exporters', () => {
    const disabledYaml = updateExporterInYaml(SAMPLE_YAML, 'otlphttp/bmchelix2', false);
    expect(disabledYaml).toContain('# keep prometheus comment');
    const parsedDisabled = parseHelixCollectorConfig(disabledYaml);
    const exp2Off = parsedDisabled.exporters.find((e) => e.id === 'otlphttp/bmchelix2');
    expect(exp2Off.enabled).toBe(false);
    expect(exp2Off.signals).toEqual([]);

    const reEnabledYaml = updateExporterInYaml(disabledYaml, 'otlphttp/bmchelix2', true);
    const parsedEnabled = parseHelixCollectorConfig(reEnabledYaml);
    const exp2On = parsedEnabled.exporters.find((e) => e.id === 'otlphttp/bmchelix2');
    expect(exp2On.enabled).toBe(true);
    expect(exp2On.signals).toEqual(['traces', 'metrics', 'logs']);
  });

  test('toggles individual signal pipelines per exporter', () => {
    const tracesOnly = updateExporterSignalsInYaml(SAMPLE_YAML, 'otlphttp/bmchelix', ['traces']);
    const parsed = parseHelixCollectorConfig(tracesOnly);
    const exp1 = parsed.exporters.find((e) => e.id === 'otlphttp/bmchelix');
    expect(exp1.signals).toEqual(['traces']);
    expect(exp1.enabled).toBe(true);
  });

  test('creates a new exporter, edits an existing exporter keeping or replacing key, and deletes an exporter', () => {
    const addedYaml = upsertExporterInYaml(SAMPLE_YAML, {
      id: 'bmchelix6',
      endpoint: 'https://newtenant.onbmc.com/v1/traces/',
      source: 'HotRod-Custom',
      apiKey: '999888777::ABCDEF123456::mysecret',
      signals: ['traces', 'logs'],
    });

    let parsed = parseHelixCollectorConfig(addedYaml);
    const added = parsed.exporters.find((e) => e.id === 'otlphttp/bmchelix6');
    expect(added).toBeDefined();
    expect(added.endpoint).toBe('https://newtenant.onbmc.com');
    expect(added.source).toBe('HotRod-Custom');
    expect(added.tenant_id).toBe('999888777');
    expect(added.signals).toEqual(['traces', 'logs']);

    // Edit existing without supplying apiKey -> preserves secret
    const editedYaml = upsertExporterInYaml(addedYaml, {
      id: 'otlphttp/bmchelix6',
      endpoint: 'https://updated-tenant.onbmc.com',
      source: 'UpdatedSource',
      apiKey: '',
      signals: ['traces', 'metrics', 'logs'],
    });
    parsed = parseHelixCollectorConfig(editedYaml);
    const edited = parsed.exporters.find((e) => e.id === 'otlphttp/bmchelix6');
    expect(edited.endpoint).toBe('https://updated-tenant.onbmc.com');
    expect(edited.source).toBe('UpdatedSource');
    expect(edited._apiKey).toBe('999888777::ABCDEF123456::mysecret');
    expect(edited.signals).toEqual(['traces', 'metrics', 'logs']);

    // Delete exporter
    const deletedYaml = deleteExporterInYaml(editedYaml, 'otlphttp/bmchelix6');
    parsed = parseHelixCollectorConfig(deletedYaml);
    expect(parsed.exporters.find((e) => e.id === 'otlphttp/bmchelix6')).toBeUndefined();
    expect(parsed.pipelines['traces/helix']).not.toContain('otlphttp/bmchelix6');
  });
});
