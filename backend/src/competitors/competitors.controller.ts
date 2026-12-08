import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  competitorIdSchema,
  CompetitorResponseDto,
  createCompetitorSchema,
  paginationQuerySchema,
  snapshotIdSchema,
  SnapshotResponseDto,
} from './competitors.dto';
import { CompetitorsService } from './competitors.service';

function parseOrBadRequest<T>(
  parsed: { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } },
  fallbackMessage: string,
): T {
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues[0]?.message ?? fallbackMessage);
  }
  return parsed.data;
}

@Controller()
export class CompetitorsController {
  constructor(private readonly competitorsService: CompetitorsService) {}

  @Get('competitors')
  async listCompetitors(): Promise<CompetitorResponseDto[]> {
    return this.competitorsService.listCompetitors();
  }

  @Post('competitors')
  @HttpCode(HttpStatus.CREATED)
  async trackCompetitor(@Body() body: unknown): Promise<CompetitorResponseDto> {
    const { id } = parseOrBadRequest(
      createCompetitorSchema.safeParse(body),
      'Invalid competitor payload',
    );
    return this.competitorsService.trackCompetitor(id);
  }

  @Delete('competitors/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeCompetitor(@Param('id') rawId: string): Promise<void> {
    const id = parseOrBadRequest(competitorIdSchema.safeParse(rawId), 'Invalid competitor id');
    await this.competitorsService.removeCompetitor(id);
  }

  @Get('competitors/:id/snapshots')
  async getSnapshots(
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<SnapshotResponseDto[]> {
    const id = parseOrBadRequest(competitorIdSchema.safeParse(rawId), 'Invalid competitor id');
    const { limit, offset } = parseOrBadRequest(
      paginationQuerySchema.safeParse(query),
      'Invalid pagination parameters',
    );
    return this.competitorsService.getCompetitorSnapshots(id, limit, offset);
  }

  @Post('competitors/:id/poll')
  @HttpCode(HttpStatus.ACCEPTED)
  async triggerPoll(
    @Param('id') rawId: string,
  ): Promise<{ queued: true; competitorId: string }> {
    const id = parseOrBadRequest(competitorIdSchema.safeParse(rawId), 'Invalid competitor id');
    return this.competitorsService.triggerImmediatePoll(id);
  }

  @Post('snapshots/:id/retry-summary')
  @HttpCode(HttpStatus.ACCEPTED)
  async retrySummary(@Param('id') rawId: string): Promise<{ queued: true; snapshotId: string }> {
    const id = parseOrBadRequest(snapshotIdSchema.safeParse(rawId), 'Invalid snapshot id');
    return this.competitorsService.retrySnapshotSummary(id);
  }
}
