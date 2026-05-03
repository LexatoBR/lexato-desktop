/**
 * Testes unitários para o NTPClient.
 * @see Requisitos 4.13, 4.14, 4.15
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

import { NTPClient } from '../ntp-client';
import * as dgram from 'dgram';

const NTP_EPOCH_DELTA = 2_208_988_800;

function createNTPResponse(t2Ms: number, t3Ms: number): Buffer {
  const buf = Buffer.alloc(48);
  buf[0] = 0x24;
  buf.writeUInt32BE(Math.floor(t2Ms / 1000) + NTP_EPOCH_DELTA, 32);
  buf.writeUInt32BE(Math.floor(((t2Ms % 1000) / 1000) * 0x100000000), 36);
  buf.writeUInt32BE(Math.floor(t3Ms / 1000) + NTP_EPOCH_DELTA, 40);
  buf.writeUInt32BE(Math.floor(((t3Ms % 1000) / 1000) * 0x100000000), 44);
  return buf;
}

function createSuccessSocket(t4: number, t2: number, t3: number) {
  const s: Record<string, ReturnType<typeof vi.fn>> = {
    on: vi.fn(), send: vi.fn(), close: vi.fn(),
  };
  s.on.mockImplementation((ev: string, h: (...a: unknown[]) => void) => {
    if (ev === 'message') {
      vi.spyOn(Date, 'now').mockReturnValue(t4);
      setTimeout(() => h(createNTPResponse(t2, t3)), 0);
    }
    return s;
  });
  s.send.mockImplementation(
    (_m: Buffer, _o: number, _l: number, _p: number, _a: string, cb?: (e: Error | null) => void) => {
      if (cb) cb(null);
    },
  );
  return s;
}

function createFailSocket() {
  const s: Record<string, ReturnType<typeof vi.fn>> = {
    on: vi.fn().mockReturnThis(), send: vi.fn(), close: vi.fn(),
  };
  s.send.mockImplementation(
    (_m: Buffer, _o: number, _l: number, _p: number, _a: string, cb?: (e: Error | null) => void) => {
      if (cb) cb(new Error('Conexão recusada'));
    },
  );
  return s;
}

describe('NTPClient', () => {
  let client: NTPClient;

  beforeEach(() => {
    NTPClient.resetInstance();
    client = NTPClient.getInstance();
    vi.clearAllMocks();
  });

  afterEach(() => { vi.restoreAllMocks(); });

  describe('Singleton', () => {
    it('deve retornar a mesma instância', () => {
      expect(NTPClient.getInstance()).toBe(NTPClient.getInstance());
    });

    it('deve criar nova instância após reset', () => {
      const a = NTPClient.getInstance();
      NTPClient.resetInstance();
      expect(NTPClient.getInstance()).not.toBe(a);
    });
  });

  describe('Estado inicial', () => {
    it('deve iniciar com offset 0 e não sincronizado', () => {
      expect(client.getOffset()).toBe(0);
      expect(client.isSynced()).toBe(false);
      expect(client.getLastSyncTime()).toBe(0);
    });
  });

  describe('sync()', () => {
    it('deve calcular offset corretamente (Requisito 4.13)', async () => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      vi.mocked(dgram.createSocket).mockReturnValue(
        createSuccessSocket(now + 10, now + 500, now + 502) as unknown as dgram.Socket,
      );
      const result = await client.sync();
      expect(Math.abs(result.offset - 496)).toBeLessThan(10);
      expect(client.isSynced()).toBe(true);
    });

    it('deve marcar reliable=true quando offset <= 2s (Requisito 4.14)', async () => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      vi.mocked(dgram.createSocket).mockReturnValue(
        createSuccessSocket(now + 5, now + 100, now + 102) as unknown as dgram.Socket,
      );
      const result = await client.sync();
      expect(result.reliable).toBe(true);
      expect(result.blocked).toBe(false);
    });

    it('deve marcar reliable=false quando offset > 2s (Requisito 4.14)', async () => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      vi.mocked(dgram.createSocket).mockReturnValue(
        createSuccessSocket(now + 5, now + 5000, now + 5002) as unknown as dgram.Socket,
      );
      const result = await client.sync();
      expect(result.reliable).toBe(false);
      expect(result.blocked).toBe(false);
    });

    it('deve marcar blocked=true quando offset > 30s (Requisito 4.15)', async () => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      vi.mocked(dgram.createSocket).mockReturnValue(
        createSuccessSocket(now + 5, now + 35000, now + 35002) as unknown as dgram.Socket,
      );
      const result = await client.sync();
      expect(result.reliable).toBe(false);
      expect(result.blocked).toBe(true);
    });

    it('deve tentar segundo servidor se o primeiro falhar', async () => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      let attempt = 0;
      vi.mocked(dgram.createSocket).mockImplementation(() => {
        attempt++;
        if (attempt === 1) return createFailSocket() as unknown as dgram.Socket;
        return createSuccessSocket(now + 5, now + 50, now + 52) as unknown as dgram.Socket;
      });
      const result = await client.sync();
      // Com 3 servidores NTP e validação cruzada, são criados 3 sockets
      expect(attempt).toBe(3);
      expect(client.isSynced()).toBe(true);
      expect(result.reliable).toBe(true);
    });

    it('deve retornar resultado não confiável se todos falharem', async () => {
      vi.mocked(dgram.createSocket).mockImplementation(
        () => createFailSocket() as unknown as dgram.Socket,
      );
      const result = await client.sync();
      expect(result.offset).toBe(0);
      expect(result.reliable).toBe(false);
      expect(result.blocked).toBe(false);
      expect(client.isSynced()).toBe(false);
    });
  });

  describe('getAdjustedTimestamp()', () => {
    it('deve retornar timestamp ISO 8601 válido', () => {
      expect(client.getAdjustedTimestamp()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('deve retornar timestamp local quando não sincronizado', () => {
      const before = Date.now();
      const tsMs = new Date(client.getAdjustedTimestamp()).getTime();
      const after = Date.now();
      expect(tsMs).toBeGreaterThanOrEqual(before);
      expect(tsMs).toBeLessThanOrEqual(after);
    });
  });
});
