import { Controller, Sse } from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { EventsService, type AppEvent } from './events.service';

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  /** Server-Sent Events stream of job/import status changes (no notification infra). */
  @Sse()
  stream(): Observable<{ data: AppEvent }> {
    return this.events.stream.pipe(map((event) => ({ data: event })));
  }
}
