// Configuração de Electron Fuses pós-build
// Desabilita funcionalidades perigosas que permitem uso do binário como runtime Node.js arbitrário
// Habilita validações de integridade ASAR e restrição de carregamento

const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
const path = require('path');

/**
 * Hook afterPack do electron-builder.
 * Recebe o contexto de build e configura os fuses no binário Electron.
 *
 * @param {Object} context - Contexto do electron-builder (appOutDir, electronPlatformName, etc.)
 */
async function configureFuses(context) {
  const { appOutDir, electronPlatformName, arch } = context;

  // Sem code signing real (CSC_LINK), os fuses modificam o binário e invalidam
  // a assinatura ad-hoc no macOS, causando SIGKILL (Code Signature Invalid).
  // resetAdHocDarwinSignature não resolve quando o build é cross-compilado
  // (runner Intel gerando binário ARM). Pular fuses até ter Developer ID.
  if (electronPlatformName === 'darwin' && !process.env.CSC_LINK) {
    console.log('[configure-fuses] Pulando fuses no macOS (sem code signing - CSC_LINK ausente)');
    console.log('[configure-fuses] Fuses serão aplicados quando Developer ID estiver configurado.');
    return;
  }

  // Determina o caminho do binário Electron conforme a plataforma
  let electronBinaryPath;
  switch (electronPlatformName) {
    case 'darwin':
      electronBinaryPath = path.join(appOutDir, 'Lexato Desktop.app', 'Contents', 'MacOS', 'Lexato Desktop');
      break;
    case 'win32':
      electronBinaryPath = path.join(appOutDir, 'Lexato Desktop.exe');
      break;
    case 'linux':
      electronBinaryPath = path.join(appOutDir, 'lexato-desktop');
      break;
    default:
      throw new Error(`Plataforma não suportada: ${electronPlatformName}`);
  }

  // Quando há code signing real, resetAdHocDarwinSignature não é necessário
  // porque o electron-builder re-assina após o afterPack.
  // Quando não há (Linux/Windows), não é necessário.
  const needsAdHocReset = false;

  console.log(`[configure-fuses] Configurando fuses para ${electronPlatformName}: ${electronBinaryPath}`);

  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: needsAdHocReset,
    // Desabilitar: impede uso do binário como runtime Node.js
    [FuseV1Options.RunAsNode]: false,
    // Desabilitar: impede inspeção via --inspect em produção
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    // Desabilitar: impede injeção via NODE_OPTIONS
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    // Habilitar: valida integridade do ASAR embutido
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    // Habilitar: carrega aplicação apenas do ASAR (impede sideloading)
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });

  console.log('[configure-fuses] Fuses configurados com sucesso');
}

module.exports = configureFuses;
