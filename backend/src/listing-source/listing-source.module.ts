import { Module } from '@nestjs/common';
import { DI_TOKENS } from '../common/constants';
import { ListingSourceClient } from './listing-source.client';

@Module({
  providers: [
    ListingSourceClient,
    {
      provide: DI_TOKENS.LISTING_SOURCE_CLIENT,
      useExisting: ListingSourceClient,
    },
  ],
  exports: [DI_TOKENS.LISTING_SOURCE_CLIENT],
})
export class ListingSourceModule {}
