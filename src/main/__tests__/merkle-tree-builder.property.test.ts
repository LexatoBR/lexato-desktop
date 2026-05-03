/**
 * Teste de propriedade para o MerkleTreeBuilder.
 *
 * Propriedade 2: Determinismo da Merkle Tree
 * Para qualquer conjunto de folhas, `build(leaves)` deve sempre produzir
 * o mesmo `root` hash.
 *
 * **Valida: Requisitos 29.1, 29.4**
 *
 * @see design.md — MerkleTreeBuilder interface
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { MerkleTreeBuilder } from '../merkle-tree-builder';
import type { MerkleLeaf } from '../../shared/types';

/** Tipos válidos de folha da Merkle Tree */
const leafTypes: MerkleLeaf['type'][] = ['capture', 'html', 'metadata', 'forensic_log'];

/** Gerador de hash hexadecimal SHA-256 (64 caracteres) */
const hexHash64 = fc.stringMatching(/^[0-9a-f]{64}$/);

/** Gerador de MerkleLeaf arbitrário */
const arbMerkleLeaf: fc.Arbitrary<MerkleLeaf> = fc.record({
  type: fc.constantFrom(...leafTypes),
  hash: hexHash64,
  label: fc.string({ minLength: 1, maxLength: 50 }),
});

/** Gerador de array de folhas (1 a 20 folhas) */
const arbMerkleLeaves: fc.Arbitrary<MerkleLeaf[]> = fc.array(arbMerkleLeaf, {
  minLength: 1,
  maxLength: 20,
});

describe('MerkleTreeBuilder — Teste de Propriedade', () => {
  /**
   * Propriedade 2: Determinismo da Merkle Tree
   *
   * Para qualquer conjunto de folhas gerado aleatoriamente,
   * chamar `build()` duas vezes com as mesmas folhas deve
   * produzir exatamente o mesmo hash raiz.
   *
   * **Valida: Requisitos 29.1, 29.4**
   */
  it('build() deve produzir o mesmo root hash para as mesmas folhas (determinismo)', async () => {
    const builder = new MerkleTreeBuilder();

    await fc.assert(
      fc.asyncProperty(arbMerkleLeaves, async (leaves: MerkleLeaf[]) => {
        const tree1 = await builder.build(leaves);
        const tree2 = await builder.build(leaves);

        expect(tree1.root).toBe(tree2.root);
      }),
      { numRuns: 200 },
    );
  });
});
