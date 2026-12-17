import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import type { Subscription } from 'rxjs';
import { WebSocket, WebSocketServer } from 'ws';
import { AppConfigService } from '../config/app-config.service';
import { isAllowedBrowserOrigin, isAllowedHost } from '../common/local-security';
import { CockpitService } from './cockpit.service';

/** Path the SierraChart enforcer study connects to (ws://host:port + this). */
const WS_PATH = '/api/cockpit/enforcement/ws';

/** Full-snapshot heartbeat cadence. Doubles as the study's liveness signal. */
const HEARTBEAT_MS = 15_000;

/**
 * WebSocket transport for the SierraChart ACSIL enforcer study. Replaces the old
 * ~1/min HTTP poll of `GET /api/cockpit/enforcement/config` with a push:
 *
 *   - on connect, the current {@link CockpitService.enforcementConfig} snapshot is
 *     sent immediately so the study is armed the moment it connects;
 *   - every change that matters (a manual cooldown start/stop — see
 *     {@link CockpitService.enforcementChanges$}) triggers an immediate broadcast,
 *     so a cooldown reaches SierraChart in ~one network hop;
 *   - a full-snapshot heartbeat every {@link HEARTBEAT_MS} keeps the study's
 *     freshness clock ticking and carries slower changes (lockout flips, cap/arm
 *     edits) within one interval without wiring every mutation site.
 *
 * The payload is the SAME JSON the HTTP endpoint returns, so the study's existing
 * parser is unchanged. A raw `ws` server (not socket.io) is used because the
 * study speaks a bare WebSocket upgrade via WinHTTP; it is attached to Nest's
 * underlying HTTP server in `noServer` mode so it coexists with Fastify routing.
 */
@Injectable()
export class EnforcementGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EnforcementGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly clients = new Set<WebSocket>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private changeSub?: Subscription;
  private upgradeHandler?: (req: IncomingMessage, socket: Socket, head: Buffer) => void;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly cockpit: CockpitService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer() as HttpServer | undefined;
    if (!server) {
      this.logger.warn('No HTTP server available; enforcement WebSocket disabled.');
      return;
    }

    // Only claim upgrades for our path. A near miss (stale path, trailing slash)
    // must be REFUSED, not ignored: once an 'upgrade' listener is registered Node
    // stops auto-destroying unhandled upgrade sockets, so returning here would
    // leave the client hanging until its own receive timeout with no clue why.
    // We are the only upgrade listener on this server, so a 404 is safe here.
    this.upgradeHandler = (req, socket, head) => {
      const path = ((req.url ?? '').split('?')[0] ?? '').replace(/\/+$/, '') || '/';
      if (path !== WS_PATH) {
        this.logger.warn(`Rejected WebSocket upgrade for unknown path: ${path}`);
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const host = req.headers.host;
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const extraHosts = this.config.allowedHosts;
      if (
        !isAllowedHost(host, extraHosts) ||
        !isAllowedBrowserOrigin(origin, host, this.config.webOrigin, this.config.port, extraHosts)
      ) {
        this.logger.warn(`Rejected WebSocket upgrade due to untrusted Host/Origin (${host ?? ''} / ${origin ?? ''})`);
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws));
    };
    server.on('upgrade', this.upgradeHandler);

    // Immediate push on any enforcement-affecting change (e.g. a manual cooldown).
    this.changeSub = this.cockpit.enforcementChanges$.subscribe(() => {
      void this.broadcastSnapshot();
    });

    // Full-snapshot heartbeat: liveness + slower changes.
    this.heartbeat = setInterval(() => {
      if (this.clients.size > 0) void this.broadcastSnapshot();
    }, HEARTBEAT_MS);

    this.logger.log(`Enforcement WebSocket ready at ${WS_PATH}`);
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.changeSub?.unsubscribe();
    const server = this.adapterHost.httpAdapter?.getHttpServer() as HttpServer | undefined;
    if (server && this.upgradeHandler) server.off('upgrade', this.upgradeHandler);
    for (const ws of this.clients) ws.terminate();
    this.clients.clear();
    this.wss.close();
  }

  private onConnection(ws: WebSocket): void {
    this.clients.add(ws);
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => this.clients.delete(ws));
    // Snapshot on connect so the study arms without waiting for the first heartbeat.
    void this.sendSnapshot(ws);
  }

  /** Compute one fresh snapshot and send it to every connected study. */
  private async broadcastSnapshot(): Promise<void> {
    if (this.clients.size === 0) return;
    const json = await this.snapshotJson();
    if (json == null) return;
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(json);
    }
  }

  private async sendSnapshot(ws: WebSocket): Promise<void> {
    const json = await this.snapshotJson();
    if (json != null && ws.readyState === WebSocket.OPEN) ws.send(json);
  }

  private async snapshotJson(): Promise<string | null> {
    try {
      return JSON.stringify(await this.cockpit.enforcementConfig());
    } catch (err) {
      this.logger.error('Failed to build enforcement snapshot', err as Error);
      return null;
    }
  }
}
