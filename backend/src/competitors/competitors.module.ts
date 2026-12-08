import { Module } from '@nestjs/common';
import { PollingModule } from '../polling/polling.module';
import { SummarizationModule } from '../summarization/summarization.module';
import { CompetitorsController } from './competitors.controller';
import { CompetitorsService } from './competitors.service';

@Module({
  imports: [PollingModule, SummarizationModule],
  controllers: [CompetitorsController],
  providers: [CompetitorsService],
})
export class CompetitorsModule {}
