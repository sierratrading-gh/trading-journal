import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ApiKeyGuard, constantTimeSecretEquals } from '../src/common/api-key.guard';
import { extractHostname, isAllowedBrowserOrigin, isAllowedHost } from '../src/common/local-security';
import { AnnotationsService } from '../src/annotations/annotations.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { PrismaService } from '../src/prisma/prisma.service';

function mockHttpContext(headers: Record<string, string | undefined>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe('ApiKeyGuard & constantTimeSecretEquals', () => {
  const strongKey = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

  it('compares secrets safely regardless of length difference', () => {
    expect(constantTimeSecretEquals(strongKey, strongKey)).toBe(true);
    expect(constantTimeSecretEquals('short', strongKey)).toBe(false);
    expect(constantTimeSecretEquals(`${strongKey}x`, strongKey)).toBe(false);
  });

  it('accepts valid x-api-key and Bearer headers', () => {
    const guard = new ApiKeyGuard({ ingestApiKey: strongKey } as AppConfigService);
    expect(guard.canActivate(mockHttpContext({ 'x-api-key': strongKey }))).toBe(true);
    expect(guard.canActivate(mockHttpContext({ authorization: `Bearer ${strongKey}` }))).toBe(true);
  });

  it('rejects missing, wrong, or weak (<16 chars) configured keys', () => {
    const guard = new ApiKeyGuard({ ingestApiKey: strongKey } as AppConfigService);
    expect(() => guard.canActivate(mockHttpContext({}))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(mockHttpContext({ 'x-api-key': 'wrong-key-value-123456' }))).toThrow(
      UnauthorizedException,
    );

    const weakGuard = new ApiKeyGuard({ ingestApiKey: 'too-short' } as AppConfigService);
    expect(() => weakGuard.canActivate(mockHttpContext({ 'x-api-key': 'too-short' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('blocks browser cross-origin requests on ingest endpoints even with a key', () => {
    const guard = new ApiKeyGuard({ ingestApiKey: strongKey } as AppConfigService);
    expect(() =>
      guard.canActivate(mockHttpContext({ 'x-api-key': strongKey, origin: 'https://evil.example' })),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(mockHttpContext({ 'x-api-key': strongKey, 'sec-fetch-site': 'cross-site' })),
    ).toThrow(ForbiddenException);
  });
});

describe('local-security host & origin checks', () => {
  it('allows loopback and Docker service hosts and rejects DNS-rebinding domains', () => {
    expect(extractHostname('localhost:3001')).toBe('localhost');
    expect(extractHostname('[::1]:3001')).toBe('[::1]');
    expect(isAllowedHost('localhost:3001')).toBe(true);
    expect(isAllowedHost('127.0.0.1:3001')).toBe(true);
    expect(isAllowedHost('app:3001')).toBe(true);
    expect(isAllowedHost('rebind.attacker.example:3001')).toBe(false);
    expect(isAllowedHost('mybox.tailnet.ts.net:3001', ['mybox.tailnet.ts.net'])).toBe(true);
  });

  it('allows same-origin and Vite dev origins while blocking cross-site origins', () => {
    expect(
      isAllowedBrowserOrigin('http://localhost:5173', 'localhost:3001', 'http://localhost:5173', 3001),
    ).toBe(true);
    expect(
      isAllowedBrowserOrigin('http://127.0.0.1:5173', 'localhost:3001', 'http://localhost:5173', 3001),
    ).toBe(true);
    expect(
      isAllowedBrowserOrigin('http://localhost:3001', 'localhost:3001', 'http://localhost:5173', 3001),
    ).toBe(true);
    expect(
      isAllowedBrowserOrigin('https://evil.example', 'localhost:3001', 'http://localhost:5173', 3001),
    ).toBe(false);
  });
});

describe('cross-platform file path guards', () => {
  it('allows reading screenshots inside screenshotsDir and blocks sibling-prefix escapes on all OSes', async () => {
    const base = mkdtempSync(join(tmpdir(), 'tj-shots-'));
    try {
      const rootDir = join(base, 'screenshots');
      const siblingDir = join(base, 'screenshots-evil');
      mkdirSync(join(rootDir, 'trade-1'), { recursive: true });
      mkdirSync(siblingDir, { recursive: true });

      const validFile = join(rootDir, 'trade-1', 'shot.png');
      const escapeFile = join(siblingDir, 'leak.png');
      writeFileSync(validFile, Buffer.from('png-ok'));
      writeFileSync(escapeFile, Buffer.from('secret'));

      const rows = new Map([
        ['ok', { id: 'ok', tradeId: 'trade-1', filePath: validFile, mimeType: 'image/png' }],
        ['evil', { id: 'evil', tradeId: 'trade-1', filePath: escapeFile, mimeType: 'image/png' }],
      ]);
      const prisma = {
        tradeScreenshot: {
          findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
        },
      } as unknown as PrismaService;
      const cfg = { screenshotsDir: rootDir } as AppConfigService;
      const svc = new AnnotationsService(prisma, cfg);

      const res = await svc.readScreenshot('trade-1', 'ok');
      expect(res.buffer.toString()).toBe('png-ok');
      await expect(svc.readScreenshot('trade-1', 'evil')).rejects.toThrow();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
