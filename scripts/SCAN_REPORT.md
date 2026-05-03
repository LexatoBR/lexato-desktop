# Relatório de Conformidade — Scanner de Padrões Sensíveis

**Data de execução**: Verificação final pré-publicação
**Diretório escaneado**: `.github/open_source/desktop/`
**Comando**: `npx tsx scripts/scan-secrets.ts .github/open_source/desktop/`

## Resultado

**26 achados** — todos classificados como **falsos positivos esperados**.

## Detalhamento dos Achados

### `scripts/scan-secrets.ts` (7 achados)

O próprio scanner contém os padrões sensíveis como strings literais nas definições de regex.
Esses são os padrões de busca, não dados sensíveis reais.

- Linha 46: Regex de detecção de token de autenticação
- Linha 56: Regex de detecção de ID numérico de infraestrutura
- Linha 57: Regex de detecção de nome de zona de armazenamento
- Linhas 63-64: Regex de detecção de tokens de pagamento
- Linhas 67-68: Regex de detecção de tokens de repositório
- Linha 71: Regex de detecção de chave privilegiada de banco

### `scripts/__tests__/scan-secrets.test.ts` (19 achados)

Os testes unitários e de propriedade contêm exemplos dos padrões para validar
que o scanner os detecta corretamente. São dados de teste, não credenciais reais.

- Linhas 21-34: Fixtures de teste com exemplos de cada padrão
- Linhas 190-191: Dados de teste para propriedade de detecção

## Arquivos Verificados (sem achados)

Os seguintes arquivos foram escaneados e estão **limpos**:

- `.env.example` — apenas placeholders genéricos
- `.gitignore` — regras de exclusão
- `CHANGELOG.md` — sanitizado (sem URLs de produção)
- `CONTRIBUTING.md` — guia de contribuição
- `LICENSE` — texto AGPL-3.0
- `README.md` — sanitizado (sem dados sensíveis)
- `SECURITY.md` — política de segurança
- `build/entitlements.mac.plist` — configuração macOS
- `docs/certificate-pinning.md` — sanitizado (placeholders genéricos)
- `scripts/vitest.config.ts` — configuração de testes

## Conclusão

O diretório `.github/open_source/desktop/` está **pronto para publicação**.
Todos os achados são falsos positivos do próprio scanner e seus testes.
Nenhum dado sensível real permanece nos arquivos do repositório.

## Exceções Aceitas

1. **`scripts/scan-secrets.ts`** — contém padrões como strings de busca (necessário para funcionamento)
2. **`scripts/__tests__/scan-secrets.test.ts`** — contém padrões como dados de teste (necessário para validação)

Esses arquivos são parte da infraestrutura de segurança do repositório e seus "achados"
são inerentes à sua função. Não representam risco de exposição de dados sensíveis.
