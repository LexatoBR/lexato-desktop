# Changelog

Todas as mudanças relevantes deste projeto serão documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/),
e este projeto adere ao [Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [1.0.8] - 2026-04-20

### Removido
- Barra de progresso de 4 passos (Configurar, Capturar, Revisar, Processar) do fluxo de captura
  - Ocupava espaço na parte superior sem agregar valor ao fluxo
  - Melhora a área útil para os campos importantes da captura

## [1.0.7] - 2026-04-20

### Corrigido
- Crash silencioso na inicialização do app empacotado causado pelo env-validator
  - O esbuild `define` não substitui acessos dinâmicos (`process.env[varName]`)
  - Corrigido para usar acessos estáticos que o esbuild substitui corretamente
  - Afetava todas as plataformas (macOS, Windows, Linux)

### Melhorado
- Versão do Lexato Desktop exibida na tela de carregamento inicial (antes do login)
- Sidebar agora exibe "Lexato Desktop v.X.Y.Z" em vez de apenas "v. X.Y.Z"
- Ícones para Windows (.ico) regenerados com 7 tamanhos (16-256px) a partir do favicon SVG
- Ícone para Linux regenerado sem fundo (transparente), seguindo padrão da plataforma
- Ícone macOS (.icns) mantido com cantos arredondados conforme padrão Apple

## [1.0.6] - 2026-04-17

### Adicionado
- Build do processo main via esbuild com injeção de variáveis de ambiente em build-time
- Validador de variáveis de ambiente (`env-validator.ts`) para garantir configuração correta
- Componente `FlowProgressIndicator` para indicação de progresso com animação fluida
- Componente `RippleEffect` para feedback visual de interações
- Componente `PreviewPageSkeleton` para carregamento da página de preview
- Componente `Tooltip` com acessibilidade aprimorada
- Testes unitários para build-main, env-validator, Tooltip, FlowProgressIndicator e RippleEffect
- Testes de integração para navegação e progresso

### Melhorado
- Pipeline de release com upload para CDN de distribuição (sem dependência de GitHub Actions artifacts)
- UX da página de captura com `CaptureActionBar` e `CaptureTypeCards` refinados
- Página de processamento com melhor feedback visual e estados de progresso
- Página de pré-captura e preview com transições mais suaves
- Gerenciador de notificações desktop aprimorado
- Gerenciador de modo de janela (`window-mode-manager`) otimizado
- Gerenciador de atalhos de teclado com melhor responsividade
- Sincronização de sessão entre janelas refinada
- Upload manager com tratamento de erros aprimorado
- Captura de screenshots com melhor performance
- Store de captura com observabilidade integrada
- Estilos globais CSS refinados
- Configuração do Vite otimizada

### Segurança
- Auditoria completa de segurança: WebPreferences, preload, IPC, cert-pinning, ASAR fuses
- Auditoria de code signing, navegação, secret storage, lockdown, integridade forense
- Auditoria de auto-update, build flags, supply chain, CSP, hardening de plataforma
- Documentação de certificate pinning para CDN de distribuição
- Preload script com isolamento de contexto reforçado
- Validação de IPC channels aprimorada

### Corrigido
- Caminho do main entry point no package.json (`dist/main/main.js`)
- Hashes de referência multi-plataforma no PISA engine

## [1.0.5] - 2026-04-15

### Adicionado
- Estrutura inicial do app Electron (captura de evidências digitais)
- Sistema de captura de screenshots e vídeo com integridade forense
- Autenticação via Supabase com certificate pinning
- Upload resumível com verificação de hash SHA-256
- Motor PISA para certificação de evidências
- Árvore de Merkle para integridade de capturas
- Logger forense com cadeia de custódia
- Cliente NTP para sincronização temporal confiável
- Scanner de processos para detecção de adulteração
- Gerenciador de lockdown durante capturas
- Sistema de auto-atualização via electron-updater
- Gerenciador de atalhos de teclado
- Sincronização de sessão entre janelas
- Interceptador de requisições para captura web
- Limpeza automática de cache
- Verificação de permissões do sistema
