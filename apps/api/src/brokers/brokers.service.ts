import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import type { BrokerConnection, Prisma } from '@prisma/client';
import {
  BROKER_CATALOG,
  BROKER_ENVIRONMENTS,
  DESKTOP_PLATFORM_CATALOG,
  getBrokerDescriptor,
  maskSecretHint,
  type BrokerConnectionDto,
  type BrokerDescriptor,
  type BrokerEnvironment,
  type BrokerId,
  type CreateBrokerConnectionDto,
  type DesktopPlatformDescriptor,
  type IngestBrokerConnectionDto,
  type SecretStateDto,
  type TestBrokerConnectionDraftDto,
  type TestBrokerConnectionResultDto,
  type UpdateBrokerConnectionDto,
  type UpdateBrokerConnectionStateDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { ProviderRegistryService } from '../market-data/provider-registry.service';
import { AppException } from '../common/app-error';

const execFileAsync = promisify(execFile);

function cleanEnvironment(
  env: unknown,
  descriptor: BrokerDescriptor,
): BrokerEnvironment {
  if (
    typeof env === 'string' &&
    (BROKER_ENVIRONMENTS as readonly string[]).includes(env) &&
    descriptor.environments.includes(env as BrokerEnvironment)
  ) {
    return env as BrokerEnvironment;
  }
  return descriptor.defaultEnvironment;
}

@Injectable()
export class BrokersService {
  private readonly logger = new Logger(BrokersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly providerRegistry: ProviderRegistryService,
  ) {}

  getCatalog(): {
    brokers: readonly BrokerDescriptor[];
    desktopPlatforms: readonly DesktopPlatformDescriptor[];
  } {
    return {
      brokers: BROKER_CATALOG,
      desktopPlatforms: DESKTOP_PLATFORM_CATALOG,
    };
  }

  async list(): Promise<BrokerConnectionDto[]> {
    const rows = await this.prisma.brokerConnection.findMany({
      orderBy: [{ createdAt: 'asc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  async get(id: string): Promise<BrokerConnectionDto> {
    const row = await this.prisma.brokerConnection.findUnique({ where: { id } });
    if (!row) throw AppException.of('error.notFound', { resource: 'brokerConnection' }, 404);
    return this.toDto(row);
  }

  async create(dto: CreateBrokerConnectionDto): Promise<BrokerConnectionDto> {
    const descriptor = getBrokerDescriptor(dto.brokerId);
    if (!descriptor) {
      throw AppException.of('error.validation', { field: 'brokerId' }, 422);
    }

    const cleanedCreds = this.sanitizeCredentials(descriptor, dto.credentials ?? {}, {});
    for (const field of descriptor.fields) {
      if (field.required && !cleanedCreds[field.key]) {
        throw AppException.of('error.validation', { field: field.key }, 422);
      }
    }

    const label = (dto.label ?? '').trim().slice(0, 120) || descriptor.name;
    const environment = cleanEnvironment(dto.environment, descriptor);
    const statementTimezone = (dto.statementTimezone ?? 'UTC').trim().slice(0, 64) || 'UTC';
    const pollIntervalSec = Math.round(
      Math.min(3600, Math.max(5, Number(dto.pollIntervalSec ?? descriptor.defaultPollSec) || descriptor.defaultPollSec)),
    );
    const backfillDays = Math.round(
      Math.min(365, Math.max(1, Number(dto.backfillDays ?? 30) || 30)),
    );

    const encryptedCredentials = this.config.encryptValue(JSON.stringify(cleanedCreds));

    const created = await this.prisma.brokerConnection.create({
      data: {
        brokerId: descriptor.id,
        label,
        enabled: dto.enabled ?? true,
        environment,
        statementTimezone,
        pollIntervalSec,
        backfillDays,
        encryptedCredentials,
      },
    });

    // Automatically ensure the managed `broker-sync` provider is enabled when creating an enabled connection.
    if (created.enabled && !this.config.getProvidersSettingsDto()['broker-sync'].enabled) {
      await this.config.updateProvidersSettings({ 'broker-sync': { enabled: true } });
    }
    this.notifySyncChanged();

    return this.toDto(created);
  }

  async update(id: string, dto: UpdateBrokerConnectionDto): Promise<BrokerConnectionDto> {
    const existing = await this.prisma.brokerConnection.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'brokerConnection' }, 404);

    const descriptor = getBrokerDescriptor(existing.brokerId);
    if (!descriptor) {
      throw AppException.of('error.validation', { field: 'brokerId' }, 422);
    }

    const data: Prisma.BrokerConnectionUpdateInput = {};
    if (dto.label !== undefined) {
      data.label = dto.label.trim().slice(0, 120) || descriptor.name;
    }
    if (dto.enabled !== undefined) {
      data.enabled = Boolean(dto.enabled);
    }
    if (dto.environment !== undefined) {
      data.environment = cleanEnvironment(dto.environment, descriptor);
    }
    if (dto.statementTimezone !== undefined) {
      data.statementTimezone = dto.statementTimezone.trim().slice(0, 64) || 'UTC';
    }
    if (dto.pollIntervalSec !== undefined) {
      data.pollIntervalSec = Math.round(
        Math.min(3600, Math.max(5, Number(dto.pollIntervalSec) || existing.pollIntervalSec)),
      );
    }
    if (dto.backfillDays !== undefined) {
      data.backfillDays = Math.round(
        Math.min(365, Math.max(1, Number(dto.backfillDays) || existing.backfillDays)),
      );
    }
    if (dto.credentials !== undefined) {
      const prevCreds = this.decryptCredentials(existing.encryptedCredentials);
      const merged = this.sanitizeCredentials(descriptor, dto.credentials, prevCreds);
      data.encryptedCredentials = this.config.encryptValue(JSON.stringify(merged));
    }

    const updated = await this.prisma.brokerConnection.update({ where: { id }, data });
    this.notifySyncChanged();
    return this.toDto(updated);
  }

  async remove(id: string): Promise<void> {
    const existing = await this.prisma.brokerConnection.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'brokerConnection' }, 404);
    await this.prisma.brokerConnection.delete({ where: { id } });
    this.notifySyncChanged();
  }

  private notifySyncChanged(): void {
    const remote = this.config.getProviderRemoteConfig('broker-sync');
    const manifest = this.config.getProviderManifest();
    this.providerRegistry.notifyConfigUpdated('broker-sync', remote.version, manifest.version);
  }

  /** Decrypted list for the authenticated `/api/ingest/broker-connections` endpoint. */
  async listEnabledForIngest(): Promise<IngestBrokerConnectionDto[]> {
    const rows = await this.prisma.brokerConnection.findMany({
      where: { enabled: true },
      orderBy: [{ createdAt: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      brokerId: row.brokerId as BrokerId,
      label: row.label,
      environment: row.environment as BrokerEnvironment,
      statementTimezone: row.statementTimezone,
      pollIntervalSec: row.pollIntervalSec,
      backfillDays: row.backfillDays,
      credentials: this.decryptCredentials(row.encryptedCredentials),
      cursor:
        row.cursorJson && typeof row.cursorJson === 'object' && !Array.isArray(row.cursorJson)
          ? (row.cursorJson as Record<string, unknown>)
          : null,
    }));
  }

  /** Persist cursor, health status, and any rotated tokens reported by `broker-sync`. */
  async updateStateFromIngest(id: string, dto: UpdateBrokerConnectionStateDto): Promise<void> {
    const existing = await this.prisma.brokerConnection.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'brokerConnection' }, 404);

    const data: Prisma.BrokerConnectionUpdateInput = {};
    if (dto.status) data.lastStatus = dto.status;
    if (dto.error !== undefined) data.lastError = dto.error ? dto.error.slice(0, 500) : null;
    if (dto.lastSyncAt) data.lastSyncAt = new Date(dto.lastSyncAt);
    if (dto.cursor !== undefined) {
      data.cursorJson = (dto.cursor ?? null) as Prisma.InputJsonValue;
    }
    if (dto.rotatedCredentials && Object.keys(dto.rotatedCredentials).length > 0) {
      const prev = this.decryptCredentials(existing.encryptedCredentials);
      const next = { ...prev, ...dto.rotatedCredentials };
      data.encryptedCredentials = this.config.encryptValue(JSON.stringify(next));
    }
    await this.prisma.brokerConnection.update({ where: { id }, data });
  }

  /** Test an already-saved connection using its decrypted credentials. */
  async testConnection(id: string): Promise<TestBrokerConnectionResultDto> {
    const existing = await this.prisma.brokerConnection.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'brokerConnection' }, 404);
    const creds = this.decryptCredentials(existing.encryptedCredentials);
    return this.runAdapterCheck({
      brokerId: existing.brokerId as BrokerId,
      environment: existing.environment as BrokerEnvironment,
      statementTimezone: existing.statementTimezone,
      credentials: creds,
    });
  }

  /** Test unsaved credentials directly (used by Settings and Setup Wizard before saving). */
  async testDraft(dto: TestBrokerConnectionDraftDto): Promise<TestBrokerConnectionResultDto> {
    const descriptor = getBrokerDescriptor(dto.brokerId);
    if (!descriptor) {
      return { ok: false, message: `Unknown broker: ${dto.brokerId}` };
    }
    const creds = this.sanitizeCredentials(descriptor, dto.credentials ?? {}, {});
    for (const field of descriptor.fields) {
      if (field.required && !creds[field.key]) {
        return { ok: false, message: `Missing required field: ${field.label}` };
      }
    }
    return this.runAdapterCheck({
      brokerId: descriptor.id,
      environment: cleanEnvironment(dto.environment, descriptor),
      statementTimezone: dto.statementTimezone || 'UTC',
      credentials: creds,
    });
  }

  /**
   * Delegate read-only connection testing to our Python `broker-sync` adapter CLI so
   * connection checks always execute the exact same signing/auth code path as live sync.
   */
  private async runAdapterCheck(
    payload: TestBrokerConnectionDraftDto,
  ): Promise<TestBrokerConnectionResultDto> {
    const scriptPath = resolve(process.cwd(), 'providers', 'trade-activity', 'broker-sync', 'provider.py');
    const pythonBin = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
    try {
      const { stdout } = await execFileAsync(
        pythonBin,
        [scriptPath, '--test-json', JSON.stringify(payload)],
        { timeout: 25_000, maxBuffer: 2 * 1024 * 1024 },
      );
      const parsed = JSON.parse(stdout.trim()) as TestBrokerConnectionResultDto;
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Broker connection test failed for ${payload.brokerId}: ${msg}`);
      return {
        ok: false,
        message: 'Could not reach broker API or test runner. Check credentials and network access.',
      };
    }
  }

  private sanitizeCredentials(
    descriptor: BrokerDescriptor,
    incoming: Record<string, string | null>,
    existing: Record<string, string>,
  ): Record<string, string> {
    const allowed = new Set(descriptor.fields.map((f) => f.key));
    const next: Record<string, string> = { ...existing };
    for (const [key, raw] of Object.entries(incoming)) {
      if (!allowed.has(key)) continue;
      if (raw === null || raw === '') {
        delete next[key];
      } else if (typeof raw === 'string') {
        next[key] = raw.trim();
      }
    }
    return next;
  }

  private decryptCredentials(encrypted: unknown): Record<string, string> {
    const json = this.config.decryptValue(encrypted);
    if (!json) return {};
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string') out[k] = v;
        }
        return out;
      }
    } catch {
      // corrupt payload -> empty
    }
    return {};
  }

  private toDto(row: BrokerConnection): BrokerConnectionDto {
    const descriptor = getBrokerDescriptor(row.brokerId);
    const decrypted = this.decryptCredentials(row.encryptedCredentials);
    const credentials: Record<string, SecretStateDto & { value?: string }> = {};
    for (const field of descriptor?.fields ?? []) {
      const val = decrypted[field.key] ?? '';
      if (field.secret) {
        credentials[field.key] = {
          configured: val.length > 0,
          hint: maskSecretHint(val),
        };
      } else {
        credentials[field.key] = {
          configured: val.length > 0,
          hint: val || null,
          value: val,
        };
      }
    }
    return {
      id: row.id,
      brokerId: row.brokerId as BrokerId,
      label: row.label,
      enabled: row.enabled,
      environment: row.environment as BrokerEnvironment,
      statementTimezone: row.statementTimezone,
      pollIntervalSec: row.pollIntervalSec,
      backfillDays: row.backfillDays,
      credentials,
      lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
      lastStatus: (row.lastStatus as BrokerConnectionDto['lastStatus']) || 'idle',
      lastError: row.lastError,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
