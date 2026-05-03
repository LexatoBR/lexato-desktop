/**
 * Tradução de mensagens de erro do Supabase Auth para pt-BR amigável.
 * Mapeia mensagens técnicas em inglês para textos claros ao usuário.
 */

const ERROR_MAP: Record<string, string> = {
  'Invalid login credentials': 'Email ou senha incorretos. Verifique suas credenciais.',
  'Email not confirmed': 'Seu email ainda não foi confirmado. Verifique sua caixa de entrada.',
  'User not found': 'Nenhuma conta encontrada com este email.',
  'Invalid email or password': 'Email ou senha incorretos.',
  'Email rate limit exceeded': 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.',
  'For security purposes, you can only request this after': 'Aguarde alguns segundos antes de tentar novamente.',
  'User already registered': 'Este email já está cadastrado.',
  'Signup requires a valid password': 'A senha informada não é válida.',
  'Password should be at least 6 characters': 'A senha deve ter no mínimo 6 caracteres.',
  'Auth session missing': 'Sessão expirada. Faça login novamente.',
  'JWT expired': 'Sessão expirada. Faça login novamente.',
  'Invalid Refresh Token': 'Sessão expirada. Faça login novamente.',
  'Refresh Token Not Found': 'Sessão expirada. Faça login novamente.',
  'Network request failed': 'Sem conexão com o servidor. Verifique sua internet.',
  'Failed to fetch': 'Sem conexão com o servidor. Verifique sua internet.',
  'fetch failed': 'Sem conexão com o servidor. Verifique sua internet.',
};

/**
 * Traduz uma mensagem de erro para pt-BR amigável.
 * Se não encontrar tradução exata, tenta match parcial.
 * Fallback: retorna mensagem genérica.
 */
export function translateError(error: string | null | undefined): string {
  if (!error) return 'Ocorreu um erro inesperado. Tente novamente.';

  // Match exato
  if (ERROR_MAP[error]) return ERROR_MAP[error];

  // Match parcial (para mensagens que variam, ex: rate limit com tempo)
  const partialMatch = Object.entries(ERROR_MAP).find(([key]) =>
    error.toLowerCase().includes(key.toLowerCase()),
  );
  if (partialMatch) return partialMatch[1];

  // Fallback genérico
  return `Erro: ${error}`;
}
