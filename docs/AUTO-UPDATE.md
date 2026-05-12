# Auto-Update — Lexato Desktop

Documentação da arquitetura de auto-update do Lexato Desktop, lições aprendidas e guia de troubleshooting.

## Arquitetura

```
┌─────────────────┐     HTTPS      ┌──────────────────┐
│  Lexato Desktop │ ──────────────> │  AWS CloudFront  │
│  (electron-     │  latest-mac.yml │  update.lexato.  │
│   updater)      │ <────────────── │  com.br/desktop/ │
└────────┬────────┘                 └────────┬─────────┘
         │                                   │
         │                                   ▼
         │                          ┌──────────────────┐
         │                          │  S3 bucket       │
         │                          │  lexato-prod-    │
         │                          │  releases        │
         │                          └──────────────────┘
         │
         │ quitAndInstall()
         ▼
┌─────────────────┐
│  ShipIt         │  (Squirrel.Mac — macOS only)
│  Substitui o    │
│  .app bundle    │
└─────────────────┘
```

### Componentes

| Componente | Responsabilidade |
|------------|-----------------|
| `update-manager.ts` | Orquestra verificação, download e aplicação de updates |
| `electron-updater` | Biblioteca que gerencia o protocolo de update (provider generic) |
| ShipIt (Squirrel.Mac) | Processo nativo macOS que substitui o .app bundle |
| AWS CloudFront | CDN que serve manifestos e binários (origem S3 `lexato-prod-releases`) |
| `desktop-release.yml` | Pipeline CI/CD que builda, assina e publica releases |

### Fluxo no macOS

1. App inicia → `UpdateManager.initialize()` → `checkForUpdatesAsync()`
2. electron-updater consulta `https://your-update-domain.example.com/desktop/latest-mac.yml`
3. Se versão nova disponível → download automático (`autoDownload: true`)
4. Download concluído → `handleUpdateDownloaded()` → notifica renderer
5. Ao fechar o app (Cmd+Q ou `applyUpdate()`):
   - Destrói todas as janelas (remove listeners de `close`)
   - Chama `quitAndInstall(false, true)`
   - Fallback: `app.exit(0)` após 1s
6. ShipIt detecta o update staged e substitui o `.app` em `/Applications/`
7. App relança na nova versão

## Lições Aprendidas (Maio 2026)

### 1. ShipIt "App Still Running Error" no macOS

**Problema**: O ShipIt abortava a instalação porque o processo do Electron não encerrava.

**Causa raiz**:
- `window-all-closed` no macOS retornava sem `app.quit()` (comportamento padrão)
- `capture-control-window` tinha `event.preventDefault()` no handler de `close`

**Solução** (PR #179):
- `applyUpdate()`: destrói janelas + `app.exit(0)` como fallback
- `window-all-closed`: permite encerramento quando há update baixado

**Referências**:
- https://github.com/electron-userland/electron-builder/issues/3271
- https://github.com/electron/electron/issues/15453

### 2. "Cannot find module 'electron-updater'" no app.asar

**Problema**: App crashava ao iniciar com módulo não encontrado.

**Causa raiz**:
- `electron-updater` estava no array `external` do esbuild (não incluído no bundle)
- `files` do electron-builder era `["dist/**/*", "package.json"]` (sem `node_modules`)
- Com pnpm, o módulo fica hoisted no root e não é acessível em runtime

**Solução** (PR #183):
- Remover `electron-updater` do array `external` do esbuild
- O módulo é bundlado diretamente no `dist/main/main.js`
- Verificado que todos os requires internos são resolvidos estaticamente

**Regra**: Nunca marcar como `external` um módulo que não esteja garantido em `node_modules` dentro do `app.asar`. Se o `files` config não inclui `node_modules/**`, o módulo DEVE ser bundlado.

### 3. pnpm version conflict no CI

**Problema**: `pnpm/action-setup` rejeitava quando `version: 10` no workflow conflitava com `"packageManager": "pnpm@10.33.2"` no `package.json`.

**Solução** (PR #182):
- Remover o parâmetro `version` do `pnpm/action-setup`
- O action lê automaticamente do campo `packageManager`

**Regra**: Nunca especificar `version` no `pnpm/action-setup` se o `package.json` tem `packageManager` definido.

## Checklist para Novas Releases

1. [ ] Versão no `desktop/package.json` corresponde à tag
2. [ ] `pnpm install` local sem erros
3. [ ] `pnpm run build` no desktop sem erros
4. [ ] Verificar que `dist/main/main.js` NÃO contém `require("electron-updater")` externo
5. [ ] Testes passando: `pnpm test` no desktop
6. [ ] Tag criada no commit correto da main (após merge do PR)
7. [ ] Pipeline de release: todos os 3 builds (mac/win/linux) passam
8. [ ] Publicação no CDN: manifestos `latest-*.yml` atualizados

## Troubleshooting

### App não atualiza no macOS

1. Verificar logs em `~/Library/Application Support/lexato-desktop/logs/main.log`
2. Verificar ShipIt em `~/Library/Caches/com.lexato.desktop.ShipIt/ShipIt_stderr.log`
3. Se "App Still Running Error": matar processo com `killall "Lexato Desktop"` e aguardar 10s
4. Se "Installation completed successfully" mas versão não mudou: verificar se o app foi reaberto antes do ShipIt terminar

### App crasha ao iniciar após update

1. Verificar se o módulo faltante está no array `external` do esbuild
2. Se sim: remover do `external` e rebuildar
3. Alternativa: adicionar ao `files` do electron-builder: `"node_modules/<modulo>/**"`

### Manifesto com hash incorreto

1. Verificar step `[5.05/6] Verificar manifesto macOS consolidado` no CI
2. Se SHA-512 mismatch: o backup/restore de artefatos arm64 pode ter falhado
3. O manifesto é gerado a partir dos arquivos reais em disco (não dos manifestos parciais)

## Configuração Atual

```typescript
// esbuild externals (build-main.ts)
external: ['electron', 'sharp']
// electron-updater NÃO é external — é bundlado

// electron-builder files (package.json)
"files": ["dist/**/*", "package.json"]

// electron-updater config (update-manager.ts)
autoDownload: true
autoInstallOnAppQuit: true
allowDowngrade: false
provider: 'generic'
url: 'https://your-update-domain.example.com/desktop/'
```

## Logs de Diagnóstico

Todos os logs de auto-update usam o prefixo `[AUTO-UPDATE]` para facilitar filtragem:

```bash
grep "AUTO-UPDATE" ~/Library/Application\ Support/lexato-desktop/logs/main.log
```

Eventos logados:
- `UpdateManager inicializado — auto-update macOS fix ativo`
- `[AUTO-UPDATE] Download concluído — pronto para instalar`
- `[AUTO-UPDATE] Iniciando aplicação de atualização`
- `[AUTO-UPDATE] macOS: destruindo janelas antes do quitAndInstall`
- `[AUTO-UPDATE] Chamando quitAndInstall(false, true)`
- `[AUTO-UPDATE] macOS: forçando app.exit(0) — ShipIt deve assumir`
- `[AUTO-UPDATE] macOS window-all-closed: update baixado — chamando app.quit()`
