import { AppConfigService } from './app-config.service';

describe('AppConfigService', () => {
  const baseEnv = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
  };

  it('treats empty numeric and URL env vars as defaults instead of coercing to 0 or crashing', () => {
    const config = new AppConfigService({
      ...baseEnv,
      LLM_DAILY_CAP: '',
      LANGFUSE_BASE_URL: '   ',
      LLM_BASE_URL: '',
      POLL_SCHEDULER_ENABLED: 'FALSE',
      ADAPTIVE_BACKOFF_ENABLED: '0',
    });

    expect(config.llmDailyCap).toBe(2_000);
    expect(config.llmBaseUrl).toBeUndefined();
    expect(config.pollSchedulerEnabled).toBe(false);
    expect(config.adaptiveBackoffEnabled).toBe(false);
    expect(config.outboxStaleThresholdMs).toBeGreaterThan(30_000);
  });

  it('defaults ADAPTIVE_BACKOFF_ENABLED to false when omitted and parses true when enabled', () => {
    const defaultConfig = new AppConfigService({ ...baseEnv });
    const enabledConfig = new AppConfigService({
      ...baseEnv,
      ADAPTIVE_BACKOFF_ENABLED: 'true',
    });

    expect(defaultConfig.adaptiveBackoffEnabled).toBe(false);
    expect(enabledConfig.adaptiveBackoffEnabled).toBe(true);
  });

  it('rejects non-HTTP(S) and credentialed listing-source URLs', () => {
    expect(
      () =>
        new AppConfigService({
          ...baseEnv,
          LISTING_SOURCE_BASE_URL: 'https://user:secret@example.com',
        }),
    ).toThrow('Invalid environment configuration');
  });
});
