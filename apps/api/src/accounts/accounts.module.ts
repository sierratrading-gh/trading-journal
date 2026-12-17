import { Module } from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { AccountsController } from './accounts.controller';
import { AnnotationsModule } from '../annotations/annotations.module';

@Module({
  imports: [AnnotationsModule],
  providers: [AccountsService],
  controllers: [AccountsController],
})
export class AccountsModule {}
