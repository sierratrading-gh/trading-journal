import { Global, Module } from '@nestjs/common';
import { JobsService } from './jobs.service';
import { InProcessQueue } from './in-process-queue';

@Global()
@Module({
  providers: [JobsService, InProcessQueue],
  exports: [JobsService, InProcessQueue],
})
export class JobsModule {}
