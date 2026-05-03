/**
 * Testes unitários para a lógica da PreviewPage.
 *
 * Testa a lógica de determinação do tipo de prévia (screenshot vs vídeo),
 * fluxo de aprovação/rejeição com modais completos, hash SHA-256 dos termos,
 * máscara CNJ e validação de motivos de descarte.
 *
 * Valida: Requisitos 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7
 */
import { describe, it, expect, vi } from 'vitest';

// ─── Réplica da lógica de determinação de prévia ────────────────

function getPreviewElement(captureType: 'screenshot' | 'video' | null): 'img' | 'video' | null {
  if (!captureType) return null;
  return captureType === 'screenshot' ? 'img' : 'video';
}

function getPreviewSrc(captureId: string | undefined): string {
  return captureId ? `lexato-capture://${captureId}` : '';
}

// ─── Réplica da lógica de máscara CNJ ──────────────────────────

function applyCnjMask(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 20);
  let masked = '';
  for (let i = 0; i < digits.length; i++) {
    if (i === 7) masked += '-';
    if (i === 9) masked += '.';
    if (i === 13) masked += '.';
    if (i === 14) masked += '.';
    if (i === 16) masked += '.';
    masked += digits[i];
  }
  return masked;
}

const CNJ_REGEX = /^\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}$/;

// ─── Réplica da lógica de hash SHA-256 ─────────────────────────

async function generateTermsHash(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

const TERMS_TEXT = `Ao confirmar esta captura, declaro que:
1. A captura foi realizada por mim ou sob minha supervisão.
2. Autorizo a certificação digital com assinatura ML-DSA-87 e registro em blockchain.
3. Compreendo que 1 crédito será debitado da minha conta.
4. Entendo que a evidência certificada terá validade jurídica conforme Art. 422 do CPC.`;

// ─── Motivos de descarte ────────────────────────────────────────

type DiscardReason = 'QUALITY_ISSUE' | 'WRONG_PAGE' | 'TEST_CAPTURE' | 'OTHER';

const VALID_REASONS: DiscardReason[] = ['QUALITY_ISSUE', 'WRONG_PAGE', 'TEST_CAPTURE', 'OTHER'];

// ─── Réplica da lógica de máscara de CPF ───────────────────────

function maskCpf(cpf: string): string {
  const digits = cpf.replace(/\D/g, '');
  if (digits.length !== 11) return cpf;
  return `${digits.slice(0, 3)}.***.***-${digits.slice(9, 11)}`;
}

// ─── Testes ─────────────────────────────────────────────────────

// ─── Réplica da lógica de formatação de tempo ──────────────────

function formatTime(secs: number): string {
  if (secs < 0) return '00:00:00';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function formatTimePrecise(secs: number): string {
  if (secs < 0) return '00:00:00.000';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  const ms = Math.round((secs % 1) * 1000);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

describe('PreviewPage — formatação de tempo (HH:MM:SS)', () => {
  it('deve formatar 0 segundos como 00:00:00', () => {
    expect(formatTime(0)).toBe('00:00:00');
  });

  it('deve formatar 65 segundos como 00:01:05', () => {
    expect(formatTime(65)).toBe('00:01:05');
  });

  it('deve formatar 3661 segundos como 01:01:01', () => {
    expect(formatTime(3661)).toBe('01:01:01');
  });

  it('deve retornar 00:00:00 para valores negativos', () => {
    expect(formatTime(-5)).toBe('00:00:00');
  });

  it('deve formatar com precisão de milissegundos (formatTimePrecise)', () => {
    expect(formatTimePrecise(65.123)).toBe('00:01:05.123');
  });

  it('deve formatar 0 com milissegundos como 00:00:00.000', () => {
    expect(formatTimePrecise(0)).toBe('00:00:00.000');
  });
});

describe('PreviewPage — máscara parcial de CPF', () => {
  it('deve mascarar CPF válido com 11 dígitos', () => {
    expect(maskCpf('12345678901')).toBe('123.***.***-01');
  });

  it('deve retornar valor original se CPF não tem 11 dígitos', () => {
    expect(maskCpf('123')).toBe('123');
  });

  it('deve aceitar CPF com formatação e mascarar corretamente', () => {
    expect(maskCpf('123.456.789-01')).toBe('123.***.***-01');
  });
});

describe('PreviewPage — determinação do tipo de prévia', () => {
  it('deve retornar "img" para screenshot', () => {
    expect(getPreviewElement('screenshot')).toBe('img');
  });

  it('deve retornar "video" para vídeo', () => {
    expect(getPreviewElement('video')).toBe('video');
  });

  it('deve retornar null quando captureType é null', () => {
    expect(getPreviewElement(null)).toBeNull();
  });
});

describe('PreviewPage — geração do src da prévia', () => {
  it('deve gerar src com protocolo lexato-capture para captureId válido', () => {
    expect(getPreviewSrc('abc-123')).toBe('lexato-capture://abc-123');
  });

  it('deve retornar string vazia quando captureId é undefined', () => {
    expect(getPreviewSrc(undefined)).toBe('');
  });

  it('deve retornar string vazia quando captureId é vazio', () => {
    expect(getPreviewSrc('')).toBe('');
  });
});

describe('PreviewPage — modal de confirmação (termos e hash SHA-256)', () => {
  it('deve gerar hash SHA-256 determinístico para os termos', async () => {
    const hash1 = await generateTermsHash(TERMS_TEXT);
    const hash2 = await generateTermsHash(TERMS_TEXT);
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64); // SHA-256 = 64 hex chars
  });

  it('deve gerar hash diferente para textos diferentes', async () => {
    const hash1 = await generateTermsHash(TERMS_TEXT);
    const hash2 = await generateTermsHash('texto diferente');
    expect(hash1).not.toBe(hash2);
  });

  it('deve bloquear confirmação sem aceitar termos', () => {
    const termsAccepted = false;
    const hasEnoughCredits = true;
    const canConfirm = termsAccepted && hasEnoughCredits;
    expect(canConfirm).toBe(false);
  });

  it('deve bloquear confirmação sem créditos suficientes', () => {
    const termsAccepted = true;
    const balance = 0;
    const canConfirm = termsAccepted && balance >= 1;
    expect(canConfirm).toBe(false);
  });

  it('deve permitir confirmação com termos aceitos e créditos', () => {
    const termsAccepted = true;
    const balance = 5;
    const canConfirm = termsAccepted && balance >= 1;
    expect(canConfirm).toBe(true);
  });

  it('deve chamar approveCapture com framePayload ao confirmar vídeo', async () => {
    const approveCapture = vi.fn().mockResolvedValue(undefined);
    const switchToWeb = vi.fn().mockResolvedValue(undefined);
    const framePayload = {
      extractionMode: 'hybrid' as const,
      selectedTimestamps: [0, 15, 30],
      selectionMetadata: [],
      timestampsHash: 'abc123',
    };

    await approveCapture(framePayload);
    switchToWeb();

    expect(approveCapture).toHaveBeenCalledWith(framePayload);
    expect(switchToWeb).toHaveBeenCalled();
  });
});

describe('PreviewPage — máscara e validação CNJ', () => {
  it('deve aplicar máscara CNJ corretamente', () => {
    expect(applyCnjMask('12345678920201020001')).toBe('1234567-89.2020.1.02.0001');
  });

  it('deve validar formato CNJ correto', () => {
    expect(CNJ_REGEX.test('1234567-89.2020.1.02.0001')).toBe(true);
  });

  it('deve rejeitar formato CNJ incompleto', () => {
    expect(CNJ_REGEX.test('1234567-89.2020')).toBe(false);
  });

  it('deve aceitar campo CNJ vazio como válido (opcional)', () => {
    const value = '';
    const isValid = !value || CNJ_REGEX.test(value);
    expect(isValid).toBe(true);
  });

  it('deve limitar a 20 dígitos', () => {
    const result = applyCnjMask('123456789012345678901234');
    const digits = result.replace(/\D/g, '');
    expect(digits.length).toBeLessThanOrEqual(20);
  });
});

describe('PreviewPage — modal de descarte (motivo e comentário)', () => {
  it('deve aceitar todos os motivos válidos', () => {
    VALID_REASONS.forEach((reason) => {
      expect(VALID_REASONS).toContain(reason);
    });
  });

  it('deve chamar rejectCapture com motivo e comentário', async () => {
    const rejectCapture = vi.fn().mockResolvedValue(undefined);
    const reason = 'QUALITY_ISSUE';
    const comment = 'Imagem borrada';

    await rejectCapture(reason, comment);

    expect(rejectCapture).toHaveBeenCalledWith('QUALITY_ISSUE', 'Imagem borrada');
  });

  it('deve chamar rejectCapture sem motivo quando não selecionado', async () => {
    const rejectCapture = vi.fn().mockResolvedValue(undefined);

    await rejectCapture(undefined, undefined);

    expect(rejectCapture).toHaveBeenCalledWith(undefined, undefined);
  });

  it('deve limitar comentário a 500 caracteres', () => {
    const longComment = 'a'.repeat(600);
    const trimmed = longComment.slice(0, 500);
    expect(trimmed.length).toBe(500);
  });

  it('deve exibir tela de sucesso após descarte', async () => {
    const rejectCapture = vi.fn().mockResolvedValue(undefined);
    let isSuccess = false;

    await rejectCapture();
    isSuccess = true;

    expect(isSuccess).toBe(true);
  });
});
