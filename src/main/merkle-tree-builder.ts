/**
 * MerkleTreeBuilder — Constrói Árvore Merkle local (Nível 1 do PCC).
 *
 * Gera uma árvore Merkle binária a partir das folhas de uma captura
 * (hash do arquivo de captura, hash dos HTMLs, metadados e log forense).
 * O hash raiz serve como identificador único da captura.
 *
 * Implementação própria usando hash-wasm (SHA-256), sem dependências
 * externas de Merkle Tree, dado que a estrutura é simples e fixa.
 *
 * Regras:
 * - Se número ímpar de nós em qualquer nível, duplica o último nó
 * - Separação de domínio conforme RFC 6962:
 *   - Folhas: SHA-256(0x00 || hash_original)
 *   - Nós internos: SHA-256(0x01 || hash_esquerdo || hash_direito)
 * - Determinístico: mesmas folhas → mesmo hash raiz
 * - Estrutura serializável para inclusão no pacote de captura
 *
 * @module merkle-tree-builder
 * @see Requisitos 29.1, 29.2, 29.3, 29.4, 29.5, 7.5, 7.6
 * @see RFC 6962 §2.1 — Merkle Hash Trees
 */

import { sha256 } from 'hash-wasm';
import type { MerkleTree, MerkleLeaf, MerkleNode } from '../shared/types';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';

/** Prefixo de domínio para folhas (RFC 6962 §2.1) */
const LEAF_PREFIX = '00';

/** Prefixo de domínio para nós internos (RFC 6962 §2.1) */
const INTERNAL_PREFIX = '01';

/** Logger estruturado do módulo de Merkle Tree com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('MERKLE');

/**
 * Constrói uma Árvore Merkle a partir de folhas de captura.
 *
 * Uso:
 * ```typescript
 * const builder = new MerkleTreeBuilder();
 * const tree = await builder.build([
 *   { type: 'capture', hash: 'abc...', label: 'screenshot.png' },
 *   { type: 'html', hash: 'def...', label: 'pagina.mhtml' },
 *   { type: 'metadata', hash: 'ghi...', label: 'metadados da sessão' },
 *   { type: 'forensic_log', hash: 'jkl...', label: 'log forense' },
 * ]);
 * console.log(tree.root); // hash raiz SHA-256
 * ```
 */
export class MerkleTreeBuilder {
  /**
   * Gera a Árvore Merkle a partir das folhas fornecidas.
   *
   * @param leaves - Folhas da árvore (hash captura, HTMLs, metadados, log forense)
   * @param captureId - ID da captura para contexto de log (opcional)
   * @returns Árvore Merkle completa com hash raiz, nós e folhas originais
   * @throws Error se nenhuma folha for fornecida
   */
  async build(leaves: MerkleLeaf[], captureId?: string): Promise<MerkleTree> {
    const leafTypes = leaves.map((l) => l.type);
    const span = logger.startOperation('buildMerkleTree', {
      captureId,
      leafCount: leaves.length,
      leafTypes,
    });

    if (leaves.length === 0) {
      const err = new Error('Pelo menos uma folha é necessária para construir a Merkle Tree');
      logger.endOperation(span, 'failure', {
        leavesProcessed: 0,
        error: err,
        recoverable: false,
      });
      throw err;
    }

    try {
      const allNodes: MerkleNode[] = [];

      // Nível 0: folhas com prefixo de domínio 0x00 (RFC 6962 §2.1)
      let currentLevel: string[] = [];
      for (const leaf of leaves) {
        const leafHash = await sha256(LEAF_PREFIX + leaf.hash);
        currentLevel.push(leafHash);
        allNodes.push({ hash: leafHash, level: 0 });
      }

      let level = 1;

      // Constrói níveis intermediários até restar apenas o nó raiz
      while (currentLevel.length > 1) {
        const nextLevel: string[] = [];

        // Se número ímpar, duplica o último nó
        if (currentLevel.length % 2 !== 0) {
          currentLevel.push(currentLevel[currentLevel.length - 1]);
        }

        for (let i = 0; i < currentLevel.length; i += 2) {
          const left = currentLevel[i];
          const right = currentLevel[i + 1];
          // Nós internos com prefixo de domínio 0x01 (RFC 6962 §2.1)
          const parentHash = await sha256(INTERNAL_PREFIX + left + right);

          const node: MerkleNode = {
            hash: parentHash,
            left,
            right,
            level,
          };

          allNodes.push(node);
          nextLevel.push(parentHash);
        }

        currentLevel = nextLevel;
        level++;
      }

      const depth = level - 1;
      const tree: MerkleTree = {
        root: currentLevel[0],
        leaves,
        nodes: allNodes,
        depth,
      };

      logger.endOperation(span, 'success', {
        merkleRoot: tree.root,
        depth: tree.depth,
        totalNodes: allNodes.length,
        captureId,
      });

      return tree;
    } catch (err) {
      logger.endOperation(span, 'failure', {
        leavesProcessed: leaves.length,
        captureId,
        error: err,
        recoverable: false,
      });
      throw err;
    }
  }
}
