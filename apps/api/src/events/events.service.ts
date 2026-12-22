import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import type { TranslatableMessage } from '@trading-journal/shared';

/**
 * A push event for the in-app toast/badge — delivered over SSE. Covers
 * import/job status changes and, for the live-fills feature, real-time trade activity
 * (a position opened, scaled, or closed) so the Trades list / Calendar refresh live.
 */
export interface AppEvent {
  kind:
    | 'job.updated'
    | 'import.updated'
    | 'trade.opened'
    | 'trade.updated'
    | 'trade.closed'
    | 'cockpit.alert'
    | 'providers.updated'
    | 'marketData.updated';
  importBatchId?: string;
  jobId?: string;
  status?: string;
  message?: TranslatableMessage | null;
  // Live trade events:
  accountId?: string;
  accountIdentifier?: string;
  tradeId?: string;
  decisionId?: string;
  contractSymbol?: string;
  /** Signed current net position after this event (0 once flat/closed). */
  openQty?: number;
  // Cockpit tilt-alert events (kind 'cockpit.alert'): `message` carries the translatable
  // alert text; these add the rule type + severity for banner styling and notifications.
  alertType?: string;
  severity?: 'info' | 'warning' | 'critical';
  /** The trader's own pre-committed if-then response for this alert's trigger, if any. */
  ifThenResponse?: string;
  /**
   * ISO time of the trade activity behind a live trade / cockpit-alert event (the fill
   * time, not the emit time). The client stays quiet — no browser notification, sound
   * or toast — for events whose activity is old, i.e. a backlog being caught up on.
   */
  triggeredAt?: string;
}

@Injectable()
export class EventsService {
  private readonly subject = new Subject<AppEvent>();

  get stream(): Observable<AppEvent> {
    return this.subject.asObservable();
  }

  emit(event: AppEvent): void {
    this.subject.next(event);
  }
}
