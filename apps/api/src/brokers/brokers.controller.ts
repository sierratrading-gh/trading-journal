import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import type {
  BrokerConnectionDto,
  BrokerDescriptor,
  CreateBrokerConnectionDto,
  DesktopPlatformDescriptor,
  TestBrokerConnectionDraftDto,
  TestBrokerConnectionResultDto,
  UpdateBrokerConnectionDto,
} from '@trading-journal/shared';
import { BrokersService } from './brokers.service';

@Controller('brokers')
export class BrokersController {
  constructor(private readonly brokers: BrokersService) {}

  @Get('catalog')
  catalog(): {
    brokers: readonly BrokerDescriptor[];
    desktopPlatforms: readonly DesktopPlatformDescriptor[];
  } {
    return this.brokers.getCatalog();
  }

  @Get('connections')
  list(): Promise<BrokerConnectionDto[]> {
    return this.brokers.list();
  }

  @Post('connections')
  create(@Body() body: CreateBrokerConnectionDto): Promise<BrokerConnectionDto> {
    return this.brokers.create(body);
  }

  @Patch('connections/:id')
  update(
    @Param('id') id: string,
    @Body() body: UpdateBrokerConnectionDto,
  ): Promise<BrokerConnectionDto> {
    return this.brokers.update(id, body);
  }

  @Delete('connections/:id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.brokers.remove(id);
  }

  @Post('connections/:id/test')
  test(@Param('id') id: string): Promise<TestBrokerConnectionResultDto> {
    return this.brokers.testConnection(id);
  }

  @Post('connections/test-draft')
  testDraft(@Body() body: TestBrokerConnectionDraftDto): Promise<TestBrokerConnectionResultDto> {
    return this.brokers.testDraft(body);
  }
}
