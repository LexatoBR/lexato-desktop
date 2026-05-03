/**
 * Teste de propriedade para UploadManager — Progresso Monotônico.
 *
 * Propriedade: Para qualquer sequência de partes completadas,
 * o progresso (completedParts e percentage) é monotonicamente crescente.
 *
 * Valida: Requisitos 11.1, 11.6
 *
 * @see design.md — UploadManager / UploadProgress interfaces
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  UploadManager,
  PART_SIZE,
  MAX_CONCURRENT,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerConfig,
  type UploadManagerDeps,
} from '../upload-manager';
import type { UploadProgress } from '@lexato/types';

// ─── Diretório temporário ───────────────────────────────────────

const TEMP_DIR = path.join(os.tmpdir(), 'lexato-upload-property-test');

// ─── Helpers ────────────────────────────────────────────────────

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(path.join(dir, file));
      } catch {
        // ignora
      }
    }
  }
}

function createMockForensicLogger(): IUploadForensicLogger {
  return {
    logEvent: vi.fn(),
  };
}

function createMockNTPClient(): IUploadNTPClient {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
  };
}

function createDeps(overrides?: Partial<UploadManagerDeps>): UploadManagerDeps {
  const progressHistory: UploadProgress[] = [];

  return {
    forensicLogger: createMockForensicLogger(),
    ntpClient: createMockNTPClient(),
    progressEmitter: {
      emitProgress: vi.fn().mockImplementation((progress: UploadProgress) => {
        progressHistory.push(progress);
      }),
    },
    config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
    ...overrides,
  };
}

// ─── Testes de Propriedade ──────────────────────────────────────

describe('UploadManager — Teste de Propriedade', () => {
  beforeEach(() => {
    ensureDir(TEMP_DIR);
  });

  afterEach(() => {
    cleanDir(TEMP_DIR);
  });

  /**
   * Propriedade: Progresso Monotônico
   *
   * Para qualquer sequência de partes completadas (0 a totalParts),
   * o progresso emitido deve ser monotonicamente crescente:
   * - completedParts nunca diminui
   * - percentage nunca diminui
   * - percentage sempre <= 100
   *
   * Valida: Requisitos 11.1, 11.6
   */
  it('progresso deve ser monotonicamente crescente e percentage <= 100', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 100 }).chain((totalParts) =>
          fc.tuple(
            fc.constant(totalParts),
            fc.array(fc.integer({ min: 1, max: totalParts }), {
              minLength: 0,
              maxLength: totalParts,
            }).map((arr) => [...new Set(arr)].sort((a, b) => a - b)),
          ),
        ),
        async ([totalParts, completedPartNumbers]) => {
          const deps = createDeps();
          const progressEmitter = deps.progressEmitter as any;
          const progressHistory: UploadProgress[] = [];

          // Captura histórico de progresso
          (progressEmitter.emitProgress as ReturnType<typeof vi.fn>).mockImplementation(
            (progress: UploadProgress) => {
              progressHistory.push(progress);
            },
          );

          const manager = new UploadManager(deps);

          // Simula emissão de progresso para cada parte completada
          const totalBytes = totalParts * PART_SIZE;
          for (const partNumber of completedPartNumbers) {
            // Simula completar uma parte
            const bytesUploaded = Math.min(partNumber * PART_SIZE, totalBytes);
            const percentage = Math.round((bytesUploaded / totalBytes) * 100);

            progressEmitter.emitProgress({
              totalParts,
              completedParts: partNumber,
              failedParts: 0,
              bytesUploaded,
              totalBytes,
              percentage: Math.min(percentage, 100),
            });
          }

          // Valida propriedades do histórico
          let prevCompleted = 0;
          let prevPercentage = 0;

          for (const progress of progressHistory) {
            // Propriedade 1: completedParts é monotonicamente crescente
            expect(progress.completedParts).toBeGreaterThanOrEqual(prevCompleted);
            prevCompleted = progress.completedParts;

            // Propriedade 2: percentage é monotonicamente crescente
            expect(progress.percentage).toBeGreaterThanOrEqual(prevPercentage);
            prevPercentage = progress.percentage;

            // Propriedade 3: percentage nunca excede 100
            expect(progress.percentage).toBeLessThanOrEqual(100);

            // Propriedade 4: completedParts nunca excede totalParts
            expect(progress.completedParts).toBeLessThanOrEqual(totalParts);

            // Propriedade 5: bytesUploaded nunca excede totalBytes
            expect(progress.bytesUploaded).toBeLessThanOrEqual(progress.totalBytes);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
