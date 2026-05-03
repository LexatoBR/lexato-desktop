/**
 * Mapeamento de códigos de erro PISA para mensagens amigáveis ao usuário.
 *
 * Traduz os errorCodes técnicos do PISAEngine em feedback compreensível,
 * orientando o usuário sobre o que fazer para resolver o problema.
 */

interface PisaErrorFeedback {
  /** Título curto do erro (exibido no toast) */
  title: string;
  /** Descrição detalhada com orientação ao usuário */
  description: string;
  /** Ícone sugerido para o alerta na PreCapturePage */
  icon: 'shield' | 'wifi' | 'lock' | 'clock' | 'alert';
}

/**
 * Retorna título e descrição amigáveis para um código de erro PISA.
 *
 * @param errorCode - Código de erro retornado pelo PISAEngine (ex: 'PISA_ERR_PROCESS')
 * @param errorMessage - Mensagem técnica original (fallback)
 * @returns Objeto com título, descrição e ícone para feedback ao usuário
 */
export function getPisaErrorFeedback(
  errorCode: string | null | undefined,
  errorMessage: string | null | undefined,
): PisaErrorFeedback {
  switch (errorCode) {
    case 'PISA_ERR_PROCESS':
      return {
        title: 'Gravação ou compartilhamento de tela detectado',
        description:
          'Para garantir a integridade da evidência, feche programas de gravação ou compartilhamento de tela (OBS, Teams, Meet, CoScreen, etc.) e tente novamente.',
        icon: 'shield',
      };

    case 'PISA_ERR_CONNECTIVITY':
      return {
        title: 'Sem conexão com os servidores Lexato',
        description:
          'Verifique sua conexão com a internet e tente novamente. A captura requer comunicação com nossos servidores para validação de segurança.',
        icon: 'wifi',
      };

    case 'PISA_ERR_EXEC_HASH':
    case 'PISA_ERR_CHROMIUM_HASH':
      return {
        title: 'Integridade do aplicativo não verificada',
        description:
          'Não foi possível confirmar a integridade do Lexato Desktop. Reinstale o aplicativo a partir do site oficial ou tente novamente.',
        icon: 'lock',
      };

    case 'PISA_ERR_PERMISSIONS':
      return {
        title: 'Permissões obrigatórias ausentes',
        description:
          'Conceda as permissões necessárias nas configurações do sistema e tente novamente.',
        icon: 'lock',
      };

    case 'PISA_ERR_NTP_BLOCKED':
      return {
        title: 'Relógio do sistema não confiável',
        description:
          'Não foi possível sincronizar o relógio com servidores NTP. Verifique se o horário do sistema está correto e se a rede permite conexões NTP.',
        icon: 'clock',
      };

    default:
      return {
        title: 'Verificação de segurança falhou',
        description: errorMessage ?? 'Ocorreu um erro inesperado na verificação pré-captura. Tente novamente.',
        icon: 'alert',
      };
  }
}
