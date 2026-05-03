/**
 * Testes unitários para MerkleTreeBuilder.
 *
 * Valida a construção da Árvore Merkle: hash raiz determinístico,
 * tratamento de número ímpar de folhas, estrutura correta dos nós
 * e validação de entrada.
 *
 * Asserções atualizadas para separação de domínio RFC 6962 §2.1:
 * - Folhas: SHA-256(0x00 || hash_original)
 * - Nós internos: SHA-256(0x01 || hash_esquerdo || hash_direito)
 *
 * @see Requisitos 29.1, 29.2, 29.3, 29.4, 29.5, 7.5, 7.6
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { sha256 } from 'hash-wasm';
import { MerkleTreeBuilder } from '../merkle-tree-builder';
import type { MerkleLeaf } from '../../shared/types';

/** Prefixo de domínio para folhas (RFC 6962 §2.1) */
const LEAF_PREFIX = '00';

/** Prefixo de domínio para nós internos (RFC 6962 §2.1) */
const INTERNAL_PREFIX = '01';

describe('MerkleTreeBuilder', () => {
  let builder: MerkleTreeBuilder;

  beforeEach(() => {
    builder = new MerkleTreeBuilder();
  });

  // ─── Folhas típicas de uma captura ────────────────────────────

  const makeLeaves = (count: number): MerkleLeaf[] => {
    const types: MerkleLeaf['type'][] = ['capture', 'html', 'metadata', 'forensic_log'];
    return Array.from({ length: count }, (_, i) => ({
      type: types[i % types.length],
      hash: 'a'.repeat(64 - String(i).length) + String(i),
      label: `folha-${i}`,
    }));
  };

  // ─── Validação de entrada ─────────────────────────────────────

  describe('validação de entrada', () => {
    it('deve lançar erro quando nenhuma folha é fornecida', async () => {
      await expect(builder.build([])).rejects.toThrow(
        'Pelo menos uma folha é necessária'
      );
    });
  });

  // ─── Folha única ──────────────────────────────────────────────

  describe('folha única', () => {
    it('deve retornar SHA-256(0x00 || hash) como raiz quando há apenas uma folha', async () => {
      const leaves = makeLeaves(1);
      const tree = await builder.build(leaves);

      // RFC 6962: folha = SHA-256(0x00 || hash_original)
      const expectedRoot = await sha256(LEAF_PREFIX + leaves[0].hash);

      expect(tree.root).toBe(expectedRoot);
      expect(tree.leaves).toEqual(leaves);
      expect(tree.depth).toBe(0);
    });
  });

  // ─── Duas folhas ──────────────────────────────────────────────

  describe('duas folhas', () => {
    it('deve gerar hash raiz = SHA-256(0x01 || leafHash0 || leafHash1)', async () => {
      const leaves = makeLeaves(2);
      const tree = await builder.build(leaves);

      // RFC 6962: folhas com prefixo 0x00, nó interno com prefixo 0x01
      const leafHash0 = await sha256(LEAF_PREFIX + leaves[0].hash);
      const leafHash1 = await sha256(LEAF_PREFIX + leaves[1].hash);
      const expectedRoot = await sha256(INTERNAL_PREFIX + leafHash0 + leafHash1);

      expect(tree.root).toBe(expectedRoot);
      expect(tree.depth).toBe(1);
    });
  });

  // ─── Número ímpar de folhas ───────────────────────────────────

  describe('número ímpar de folhas', () => {
    it('deve duplicar o último nó quando há 3 folhas', async () => {
      const leaves = makeLeaves(3);
      const tree = await builder.build(leaves);

      // RFC 6962: folhas com prefixo 0x00
      const lh0 = await sha256(LEAF_PREFIX + leaves[0].hash);
      const lh1 = await sha256(LEAF_PREFIX + leaves[1].hash);
      const lh2 = await sha256(LEAF_PREFIX + leaves[2].hash);

      // Nível 1: nós internos com prefixo 0x01; folha duplicada para número ímpar
      const left = await sha256(INTERNAL_PREFIX + lh0 + lh1);
      const right = await sha256(INTERNAL_PREFIX + lh2 + lh2);
      // Nível 2 (raiz): nó interno com prefixo 0x01
      const expectedRoot = await sha256(INTERNAL_PREFIX + left + right);

      expect(tree.root).toBe(expectedRoot);
      expect(tree.depth).toBe(2);
    });
  });

  // ─── Quatro folhas (cenário típico de screenshot) ─────────────

  describe('quatro folhas (cenário típico)', () => {
    it('deve construir árvore correta para captura com 4 folhas', async () => {
      const leaves: MerkleLeaf[] = [
        { type: 'capture', hash: 'a'.repeat(64), label: 'screenshot.png' },
        { type: 'html', hash: 'b'.repeat(64), label: 'pagina.mhtml' },
        { type: 'metadata', hash: 'c'.repeat(64), label: 'metadados da sessão' },
        { type: 'forensic_log', hash: 'd'.repeat(64), label: 'log forense' },
      ];

      const tree = await builder.build(leaves);

      // RFC 6962: folhas com prefixo 0x00
      const lh0 = await sha256(LEAF_PREFIX + leaves[0].hash);
      const lh1 = await sha256(LEAF_PREFIX + leaves[1].hash);
      const lh2 = await sha256(LEAF_PREFIX + leaves[2].hash);
      const lh3 = await sha256(LEAF_PREFIX + leaves[3].hash);

      // Nível 1: nós internos com prefixo 0x01
      const n01 = await sha256(INTERNAL_PREFIX + lh0 + lh1);
      const n23 = await sha256(INTERNAL_PREFIX + lh2 + lh3);
      // Nível 2 (raiz): nó interno com prefixo 0x01
      const expectedRoot = await sha256(INTERNAL_PREFIX + n01 + n23);

      expect(tree.root).toBe(expectedRoot);
      expect(tree.depth).toBe(2);
      expect(tree.leaves).toEqual(leaves);
    });
  });

  // ─── Determinismo ─────────────────────────────────────────────

  describe('determinismo', () => {
    it('deve produzir o mesmo hash raiz para as mesmas folhas', async () => {
      const leaves = makeLeaves(4);

      const tree1 = await builder.build(leaves);
      const tree2 = await builder.build(leaves);

      expect(tree1.root).toBe(tree2.root);
    });
  });

  // ─── Estrutura dos nós ────────────────────────────────────────

  describe('estrutura dos nós', () => {
    it('deve incluir nós de folha no nível 0 com hash RFC 6962', async () => {
      const leaves = makeLeaves(2);
      const tree = await builder.build(leaves);

      // RFC 6962: nós de folha armazenam SHA-256(0x00 || hash_original)
      const expectedLeafHash0 = await sha256(LEAF_PREFIX + leaves[0].hash);
      const expectedLeafHash1 = await sha256(LEAF_PREFIX + leaves[1].hash);

      const leafNodes = tree.nodes.filter((n) => n.level === 0);
      expect(leafNodes).toHaveLength(2);
      expect(leafNodes[0].hash).toBe(expectedLeafHash0);
      expect(leafNodes[1].hash).toBe(expectedLeafHash1);
    });

    it('deve incluir nós intermediários com referências left/right', async () => {
      const leaves = makeLeaves(4);
      const tree = await builder.build(leaves);

      const intermediateNodes = tree.nodes.filter((n) => n.level > 0);
      for (const node of intermediateNodes) {
        expect(node.left).toBeDefined();
        expect(node.right).toBeDefined();
      }
    });

    it('nós de folha não devem ter referências left/right', async () => {
      const leaves = makeLeaves(4);
      const tree = await builder.build(leaves);

      const leafNodes = tree.nodes.filter((n) => n.level === 0);
      for (const node of leafNodes) {
        expect(node.left).toBeUndefined();
        expect(node.right).toBeUndefined();
      }
    });

    it('hash raiz deve ser formato SHA-256 hexadecimal (64 caracteres)', async () => {
      const leaves = makeLeaves(4);
      const tree = await builder.build(leaves);

      expect(tree.root).toMatch(/^[a-f0-9]{64}$/);
    });
  });
});
