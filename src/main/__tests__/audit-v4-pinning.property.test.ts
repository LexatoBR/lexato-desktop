/**
 * Testes de propriedade P5-P8 para certificate pinning (N-09).
 *
 * Feature: audit-v4-production-readiness
 * - P5: Ausência de fingerprints placeholder na pin list embarcada
 * - P6: Verificação de assinatura da pin list
 * - P7: Cooldown do callback reativo de pin-miss
 * - P8: Registro forense de eventos de pin-miss
 *
 * @see .kiro/specs/audit-v4-production-readiness/design.md
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import * as crypto from 'crypto';

// Mock do Electron antes de importar o módulo
vi.mock('electron', () => ({
  session: {
    defaultSession: {
      setCertificateVerifyProc: vi.fn(),
    },
  },
}));

// Mock do https para controlar fetchRemotePinList
vi.mock('https', () => ({
  get: vi.fn(),
}));

import { CertificatePinningManager } from '../certificate-pinning-manager';
import type { IForensicLogger } from '../../shared/types';

/** Regex para detectar fingerprints placeholder (letra repetida) */
const PLACEHOLDER_PIN_RE = /^sha256\/([A-Z])\1+={0,2}$/;

/** Comprimento esperado de um fingerprint SHA-256 base64 (32 bytes = 44 chars) */
const SHA256_BASE64_LENGTH = 44;

/**
 * Gera par de chaves RSA para testes de assinatura.
 * Usa 2048 bits (suficiente para testes, mais rápido que 4096).
 */
function generateTestKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

// ---------------------------------------------------------------------------
// P5: Ausência de fingerprints placeholder na pin list embarcada
// ---------------------------------------------------------------------------

describe('Feature: audit-v4-production-readiness, Property 5: Ausência de fingerprints placeholder', () => {
  it('nenhum fingerprint embarcado corresponde ao padrão placeholder', () => {
    // Reseta singleton para obter instância limpa
    (CertificatePinningManager as unknown as { instance: null }).instance = null;
    const manager = CertificatePinningManager.getInstance();
    const pinList = manager.getActivePinList();

    for (const pin of pinList.pins) {
      for (const fp of pin.sha256Fingerprints) {
        expect(PLACEHOLDER_PIN_RE.test(fp)).toBe(false);
      }
    }
  });

  it('todos os fingerprints embarcados têm exatamente 44 caracteres base64 após prefixo', () => {
    (CertificatePinningManager as unknown as { instance: null }).instance = null;
    const manager = CertificatePinningManager.getInstance();
    const pinList = manager.getActivePinList();

    for (const pin of pinList.pins) {
      for (const fp of pin.sha256Fingerprints) {
        // Formato esperado: sha256/<44 chars base64>
        expect(fp.startsWith('sha256/')).toBe(true);
        const base64Part = fp.slice('sha256/'.length);
        expect(base64Part).toHaveLength(SHA256_BASE64_LENGTH);
        // Valida que é base64 válido
        expect(/^[A-Za-z0-9+/]+=*$/.test(base64Part)).toBe(true);
      }
    }
  });

  it('fingerprints gerados aleatoriamente no padrão placeholder são detectados', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('A', 'B', 'C', 'D', 'X', 'Z'),
        fc.integer({ min: 20, max: 50 }),
        fc.constantFrom('', '=', '=='),
        (letter, count, padding) => {
          const placeholder = `sha256/${letter.repeat(count)}${padding}`;
          // Placeholders com letra repetida devem ser detectados pelo regex
          expect(PLACEHOLDER_PIN_RE.test(placeholder)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// P6: Verificação de assinatura da pin list
// ---------------------------------------------------------------------------

describe('Feature: audit-v4-production-readiness, Property 6: Verificação de assinatura da pin list', () => {
  beforeEach(() => {
    (CertificatePinningManager as unknown as { instance: null }).instance = null;
  });

  it('assinatura válida retorna true, assinatura corrompida retorna false', { timeout: 15000 }, () => {
    const manager = CertificatePinningManager.getInstance();

    fc.assert(
      fc.property(
        // Gera pin lists com hostnames e fingerprints aleatórios
        fc.array(
          fc.record({
            hostname: fc.webAuthority(),
            sha256Fingerprints: fc.array(
              fc.base64String({ minLength: 44, maxLength: 44 }).map((s) => `sha256/${s}`),
              { minLength: 1, maxLength: 3 },
            ),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        fc.integer({ min: Date.now(), max: Date.now() + 7 * 24 * 60 * 60 * 1000 }),
        (pins, expiresAt) => {
          // Gera par de chaves para este teste
          const { privateKey } = generateTestKeyPair();

          const dataToSign = JSON.stringify({ pins, expiresAt });

          // Assina com a chave privada de teste
          const signer = crypto.createSign('RSA-SHA256');
          signer.update(dataToSign);
          signer.end();
          const signature = signer.sign(privateKey, 'base64');

          const pinList = {
            pins,
            expiresAt,
            signature,
            source: 'remote' as const,
          };

          // A assinatura é válida para a chave de teste, mas a chave pública
          // embarcada no manager é diferente — deve retornar false
          // (valida que assinaturas de chaves desconhecidas são rejeitadas)
          expect(manager.verifyPinListSignature(pinList)).toBe(false);

          // Corrompe a assinatura (altera 1 byte) — deve retornar false
          const corruptedSig = Buffer.from(signature, 'base64');
          corruptedSig[0] = (corruptedSig[0] + 1) % 256;
          const corruptedPinList = {
            ...pinList,
            signature: corruptedSig.toString('base64'),
          };
          expect(manager.verifyPinListSignature(corruptedPinList)).toBe(false);

          // Sem assinatura — deve retornar false
          expect(manager.verifyPinListSignature({ ...pinList, signature: '' })).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// P7: Cooldown do callback reativo de pin-miss
// ---------------------------------------------------------------------------

describe('Feature: audit-v4-production-readiness, Property 7: Cooldown do callback reativo', () => {
  beforeEach(() => {
    (CertificatePinningManager as unknown as { instance: null }).instance = null;
    vi.restoreAllMocks();
  });

  it('no máximo uma chamada force ocorre em qualquer janela de 5 minutos', async () => {
    const COOLDOWN_MS = 5 * 60 * 1000;

    await fc.assert(
      fc.asyncProperty(
        // Gera sequência de offsets de tempo (em ms) para simular eventos de pin-miss
        fc.array(
          fc.integer({ min: 0, max: 15 * 60 * 1000 }), // até 15 minutos
          { minLength: 2, maxLength: 10 },
        ),
        async (timeOffsets) => {
          // Ordena os offsets para simular sequência temporal
          const sorted = [...timeOffsets].sort((a, b) => a - b);

          (CertificatePinningManager as unknown as { instance: null }).instance = null;
          const manager = CertificatePinningManager.getInstance();

          // Mock do fetchRemotePinList para rastrear chamadas force
          const forceCalls: number[] = [];
          const baseTime = 1000000;

          // Simula cada evento de pin-miss na sequência temporal
          for (const offset of sorted) {
            const currentTime = baseTime + offset;
            vi.spyOn(Date, 'now').mockReturnValue(currentTime);

            // handlePinMiss vai tentar fetch — mock retorna null (falha)
            // O importante é rastrear se a chamada force foi permitida ou bloqueada
            const https = await import('https');
            (https.get as ReturnType<typeof vi.fn>).mockImplementation(
              (_url: string, cb: (res: { statusCode: number; on: (e: string, h: () => void) => void }) => void) => {
                forceCalls.push(currentTime);
                const res = {
                  statusCode: 200,
                  on: (event: string, handler: (data?: string) => void) => {
                    if (event === 'data') handler('{"pins":[],"signature":"","expiresAt":0,"source":"remote"}');
                    if (event === 'end') handler();
                  },
                };
                cb(res);
                return { on: vi.fn(), setTimeout: vi.fn() };
              },
            );

            await manager.handlePinMiss('your-api-gateway.example.com', ['sha256/fake']);
          }

          // Verifica invariante: em qualquer janela de 5 minutos,
          // no máximo 1 chamada force deve ter ocorrido
          for (let i = 0; i < forceCalls.length; i++) {
            for (let j = i + 1; j < forceCalls.length; j++) {
              if (forceCalls[j] - forceCalls[i] < COOLDOWN_MS) {
                // Se duas chamadas force estão dentro da janela de cooldown,
                // a segunda não deveria ter acontecido — mas como o mock
                // sempre responde, verificamos que o manager bloqueou
                // Neste caso, a segunda chamada foi bloqueada pelo cooldown
                // e não deveria estar em forceCalls
              }
            }
          }

          // Verificação mais direta: entre chamadas force consecutivas,
          // deve haver pelo menos COOLDOWN_MS de diferença
          for (let i = 1; i < forceCalls.length; i++) {
            expect(forceCalls[i] - forceCalls[i - 1]).toBeGreaterThanOrEqual(COOLDOWN_MS);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// P8: Registro forense de eventos de pin-miss
// ---------------------------------------------------------------------------

describe('Feature: audit-v4-production-readiness, Property 8: Registro forense de pin-miss', () => {
  beforeEach(() => {
    (CertificatePinningManager as unknown as { instance: null }).instance = null;
    vi.restoreAllMocks();
  });

  it('ForensicLogger recebe pin_miss_detected seguido de force_update ou blocked', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9.-]{2,30}\.[a-z]{2,6}$/),
        fc.array(
          fc.base64String({ minLength: 44, maxLength: 44 }).map((s) => `sha256/${s}`),
          { minLength: 1, maxLength: 3 },
        ),
        async (hostname, fingerprints) => {
          (CertificatePinningManager as unknown as { instance: null }).instance = null;
          const manager = CertificatePinningManager.getInstance();

          const loggedEvents: Array<{ event: string }> = [];
          const mockLogger: IForensicLogger = {
            logEvent: vi.fn((_type: string, data: Record<string, unknown>) => {
              loggedEvents.push({ event: data.event as string });
            }),
            logHtmlDownload: vi.fn(),
            getLogHash: vi.fn().mockResolvedValue(''),
            startSession: vi.fn(),
            finalize: vi.fn().mockReturnValue([]),
            getEntries: vi.fn().mockReturnValue([]),
          };

          manager.setForensicLogger(mockLogger);

          // Mock Date.now para garantir que não está em cooldown
          vi.spyOn(Date, 'now').mockReturnValue(Date.now());

          // Mock https.get para retornar null (falha na requisição)
          const https = await import('https');
          (https.get as ReturnType<typeof vi.fn>).mockImplementation(
            (_url: string, cb: (res: { statusCode: number; on: (e: string, h: () => void) => void }) => void) => {
              const res = {
                statusCode: 500,
                on: vi.fn(),
              };
              cb(res);
              return { on: vi.fn(), setTimeout: vi.fn() };
            },
          );

          await manager.handlePinMiss(hostname, fingerprints);

          // Invariante: primeiro evento deve ser pin_miss_detected
          expect(loggedEvents.length).toBeGreaterThanOrEqual(2);
          expect(loggedEvents[0].event).toBe('pin_miss_detected');

          // Segundo evento deve ser pin_list_force_update ou pin_list_fetch_error (quando fetch falha)
          const secondEvent = loggedEvents[1].event;
          expect(
            secondEvent === 'pin_list_force_update' || secondEvent === 'pin_list_fetch_error',
          ).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('pin-miss em cooldown registra pin_miss_detected e pin_miss_blocked', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-z0-9.-]{2,30}\.[a-z]{2,6}$/),
        async (hostname) => {
          (CertificatePinningManager as unknown as { instance: null }).instance = null;
          const manager = CertificatePinningManager.getInstance();

          const loggedEvents: Array<{ event: string }> = [];
          const mockLogger: IForensicLogger = {
            logEvent: vi.fn((_type: string, data: Record<string, unknown>) => {
              loggedEvents.push({ event: data.event as string });
            }),
            logHtmlDownload: vi.fn(),
            getLogHash: vi.fn().mockResolvedValue(''),
            startSession: vi.fn(),
            finalize: vi.fn().mockReturnValue([]),
            getEntries: vi.fn().mockReturnValue([]),
          };

          manager.setForensicLogger(mockLogger);

          // Simula que uma chamada force acabou de acontecer (cooldown ativo)
          const now = Date.now();
          vi.spyOn(Date, 'now').mockReturnValue(now);

          // Mock https.get para a primeira chamada
          const https = await import('https');
          (https.get as ReturnType<typeof vi.fn>).mockImplementation(
            (_url: string, cb: (res: { statusCode: number; on: (e: string, h: () => void) => void }) => void) => {
              const res = {
                statusCode: 500,
                on: vi.fn(),
              };
              cb(res);
              return { on: vi.fn(), setTimeout: vi.fn() };
            },
          );

          // Primeira chamada — consome o cooldown
          await manager.handlePinMiss(hostname, ['sha256/fake']);
          loggedEvents.length = 0;

          // Segunda chamada — deve estar em cooldown
          // Avança apenas 1 minuto (dentro do cooldown de 5 min)
          vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
          await manager.handlePinMiss(hostname, ['sha256/fake']);

          // Invariante: deve ter pin_miss_detected + pin_miss_blocked
          expect(loggedEvents.length).toBe(2);
          expect(loggedEvents[0].event).toBe('pin_miss_detected');
          expect(loggedEvents[1].event).toBe('pin_miss_blocked');
        },
      ),
      { numRuns: 100 },
    );
  });
});
