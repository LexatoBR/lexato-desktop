/**
 * Testes unitários para a lógica da PreCapturePage.
 *
 * Testa a validação de URL e a lógica de habilitação do formulário
 * sem renderizar o componente React (ambiente node, sem jsdom).
 *
 * Valida: Requisitos 3.1, 3.5, 3.6
 */
import { describe, it, expect } from 'vitest';
import { isValidUrl } from '@lexato/schemas';

// ─── Lógica de validação do formulário ──────────────────────────

interface ValidationErrors {
  url?: string;
  captureType?: string;
  acknowledgment?: string;
}

function validateForm(
  url: string,
  captureType: 'screenshot' | 'video' | null,
  acknowledged: boolean,
): ValidationErrors {
  const result: ValidationErrors = {};
  if (!url.trim()) {
    result.url = 'Informe a URL de início da captura.';
  } else if (!isValidUrl(url)) {
    result.url = 'URL inválida. A URL deve começar com http:// ou https://.';
  }
  if (!captureType) {
    result.captureType = 'Selecione o tipo de captura.';
  }
  if (!acknowledged) {
    result.acknowledgment = 'Você deve confirmar ciência das orientações de segurança.';
  }
  return result;
}

// ─── Testes ─────────────────────────────────────────────────────

describe('PreCapturePage — validação de URL', () => {
  it('deve aceitar URL com https://', () => {
    expect(isValidUrl('https://exemplo.com.br')).toBe(true);
  });

  it('deve aceitar URL com http://', () => {
    expect(isValidUrl('http://exemplo.com.br')).toBe(true);
  });

  it('deve rejeitar URL vazia', () => {
    expect(isValidUrl('')).toBe(false);
  });

  it('deve rejeitar URL com apenas espaços', () => {
    expect(isValidUrl('   ')).toBe(false);
  });

  it('deve aceitar URL sem protocolo (normalização automática)', () => {
    expect(isValidUrl('exemplo.com.br')).toBe(true);
  });

  it('deve rejeitar URL com protocolo ftp://', () => {
    expect(isValidUrl('ftp://files.example.com')).toBe(false);
  });

  it('deve rejeitar URL com protocolo file://', () => {
    expect(isValidUrl('file:///etc/passwd')).toBe(false);
  });

  it('deve aceitar URL com path e query string', () => {
    expect(isValidUrl('https://exemplo.com.br/pagina?q=teste')).toBe(true);
  });

  it('deve aceitar URL com espaços ao redor (trim)', () => {
    expect(isValidUrl('  https://exemplo.com.br  ')).toBe(true);
  });
});

describe('PreCapturePage — validação do formulário', () => {
  it('deve retornar erros para todos os campos quando formulário está vazio', () => {
    const errors = validateForm('', null, false);

    expect(errors.url).toBeDefined();
    expect(errors.captureType).toBeDefined();
    expect(errors.acknowledgment).toBeDefined();
  });

  it('deve retornar sem erros quando todos os campos estão preenchidos', () => {
    const errors = validateForm('https://exemplo.com.br', 'screenshot', true);

    expect(Object.keys(errors)).toHaveLength(0);
  });

  it('deve retornar erro de URL quando URL é inválida', () => {
    const errors = validateForm('nao-e-url', 'video', true);

    expect(errors.url).toContain('http://');
    expect(errors.captureType).toBeUndefined();
    expect(errors.acknowledgment).toBeUndefined();
  });

  it('deve retornar erro de tipo quando tipo não selecionado', () => {
    const errors = validateForm('https://exemplo.com.br', null, true);

    expect(errors.url).toBeUndefined();
    expect(errors.captureType).toBeDefined();
    expect(errors.acknowledgment).toBeUndefined();
  });

  it('deve retornar erro de ciência quando checkbox não marcado', () => {
    const errors = validateForm('https://exemplo.com.br', 'screenshot', false);

    expect(errors.url).toBeUndefined();
    expect(errors.captureType).toBeUndefined();
    expect(errors.acknowledgment).toBeDefined();
  });

  it('deve aceitar tipo video como válido', () => {
    const errors = validateForm('https://exemplo.com.br', 'video', true);

    expect(Object.keys(errors)).toHaveLength(0);
  });

  it('botão deve estar habilitado somente quando formulário é válido', () => {
    // Simula a lógica: isFormValid = Object.keys(errors).length === 0
    const invalidErrors = validateForm('', null, false);
    expect(Object.keys(invalidErrors).length === 0).toBe(false);

    const validErrors = validateForm('https://exemplo.com.br', 'screenshot', true);
    expect(Object.keys(validErrors).length === 0).toBe(true);
  });
});
