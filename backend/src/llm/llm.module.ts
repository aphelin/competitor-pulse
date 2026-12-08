import { Module } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DI_TOKENS } from '../common/constants';
import { AppConfigService } from '../config/app-config.service';
import { LlmCircuitBreakerService } from './llm-circuit-breaker.service';
import { createLlmProvider } from './llm-provider.factory';
import { LangfuseTracer } from './tracing/langfuse.tracer';
import { LlmTracer } from './tracing/llm-tracer.interface';
import { StructuredLogTracer } from './tracing/structured-log.tracer';

@Module({
  providers: [
    {
      provide: DI_TOKENS.LLM_PROVIDER,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => createLlmProvider(config),
    },
    StructuredLogTracer,
    {
      provide: DI_TOKENS.LLM_TRACER,
      inject: [AppConfigService, StructuredLogTracer, PinoLogger],
      useFactory: (
        config: AppConfigService,
        logTracer: StructuredLogTracer,
        logger: PinoLogger,
      ): LlmTracer => {
        const langfuse = config.langfuseConfig;
        if (langfuse) {
          return new LangfuseTracer(langfuse, logTracer, logger);
        }
        return logTracer;
      },
    },
    LlmCircuitBreakerService,
    {
      provide: DI_TOKENS.LLM_GATEWAY,
      useExisting: LlmCircuitBreakerService,
    },
  ],
  exports: [DI_TOKENS.LLM_TRACER, DI_TOKENS.LLM_GATEWAY],
})
export class LlmModule {}
