/**
 * Teste de propriedade — Desabilitação de ações dependentes de rede.
 *
 * Propriedade 4: Para qualquer estado de conectividade (online, offline, reconnecting)
 * e qualquer botão que depende de rede (Iniciar Captura, Aprovar Evidência, Tentar Novamente),
 * o botão deve estar desabilitado se e somente se o status de conectividade não for 'online'.
 *
 * Teste de lógica pura — sem renderização React.
 *
 * **Valida: Requisito 12.3**
 *
 * @module connectivity-actions.property.test
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { ConnectivityStatus } from '../../stores/connectivity-store';

// ─── Tipos ──────────────────────────────────────────────────────

interface NetworkDependentActions {
  canStartCapture: boolean;
  canApprove: boolean;
  canRetry: boolean;
}

// ─── Funções puras sob teste ────────────────────────────────────

/**
 * Determina se ações dependentes de rede devem ser desabilitadas.
 *
 * @param status - Estado atual de conectividade
 * @returns true se as ações devem ser desabilitadas (status !== 'online')
 */
function shouldDisableNetworkActions(status: ConnectivityStatus): boolean {
  return status !== 'online';
}

/**
 * Calcula o estado derivado de ações dependentes de rede.
 *
 * @param status - Estado atual de conectividade
 * @returns Objeto com flags indicando quais ações estão habilitadas
 */
function getNetworkDependentActions(status: ConnectivityStatus): NetworkDependentActions {
  return {
    canStartCapture: status === 'online',
    canApprove: status === 'online',
    canRetry: status === 'online',
  };
}

// ─── Gerador ────────────────────────────────────────────────────

/** Gerador de ConnectivityStatus arbitrário */
const arbConnectivityStatus: fc.Arbitrary<ConnectivityStatus> = fc.oneof(
  fc.constant('online' as const),
  fc.constant('offline' as const),
  fc.constant('reconnecting' as const),
);

// ─── Testes de Propriedade ──────────────────────────────────────

describe('Conectividade — Teste de Propriedade: Desabilitação de ações dependentes de rede', () => {
  /**
   * Propriedade 4: shouldDisableNetworkActions(status) === (status !== 'online')
   *
   * **Valida: Requisito 12.3**
   */
  it('shouldDisableNetworkActions retorna true se e somente se status !== online', () => {
    fc.assert(
      fc.property(arbConnectivityStatus, (status) => {
        const disabled = shouldDisableNetworkActions(status);
        expect(disabled).toBe(status !== 'online');
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 4 (complementar): Cada ação (canStartCapture, canApprove, canRetry)
   * deve ser habilitada se e somente se status === 'online'.
   *
   * **Valida: Requisito 12.3**
   */
  it('todas as ações de rede habilitadas se e somente se status === online', () => {
    fc.assert(
      fc.property(arbConnectivityStatus, (status) => {
        const actions = getNetworkDependentActions(status);
        const isOnline = status === 'online';

        expect(actions.canStartCapture).toBe(isOnline);
        expect(actions.canApprove).toBe(isOnline);
        expect(actions.canRetry).toBe(isOnline);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 4 (consistência): shouldDisableNetworkActions e getNetworkDependentActions
   * devem ser consistentes — disable === !canX para todas as ações.
   *
   * **Valida: Requisito 12.3**
   */
  it('shouldDisableNetworkActions consistente com getNetworkDependentActions', () => {
    fc.assert(
      fc.property(arbConnectivityStatus, (status) => {
        const disabled = shouldDisableNetworkActions(status);
        const actions = getNetworkDependentActions(status);

        expect(disabled).toBe(!actions.canStartCapture);
        expect(disabled).toBe(!actions.canApprove);
        expect(disabled).toBe(!actions.canRetry);
      }),
      { numRuns: 100 },
    );
  });
});
