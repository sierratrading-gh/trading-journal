import { Module } from '@nestjs/common';
import { LeaksService } from './leaks.service';
import { LeaksController } from './leaks.controller';

@Module({
  providers: [LeaksService],
  controllers: [LeaksController],
  exports: [LeaksService],
})
export class LeaksModule {}
