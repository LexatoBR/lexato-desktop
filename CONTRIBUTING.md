# Guia de Contribuição — Lexato Desktop

Obrigado pelo interesse em contribuir com o Lexato Desktop. Este documento descreve o processo de contribuição, padrões de código e boas práticas para manter a qualidade do projeto.

Saiba mais sobre o projeto em [lexato.com.br](https://lexato.com.br).


## Como contribuir

### Fluxo de contribuição

1. **Fork**: crie um fork do repositório na sua conta GitHub
2. **Branch**: crie uma branch a partir de `main` com nome descritivo
   - `feat/descricao-curta` para funcionalidades
   - `fix/descricao-curta` para correções
   - `docs/descricao-curta` para documentação
3. **Implemente**: faça suas alterações seguindo os padrões descritos abaixo
4. **Teste**: garanta que os testes existentes passam e adicione testes para código novo
5. **Pull Request**: abra um PR para a branch `main` do repositório original

### Antes de começar

- Verifique se já existe uma issue aberta para o que você pretende resolver
- Para mudanças significativas, abra uma issue primeiro para discutir a abordagem
- Issues marcadas com `good first issue` são indicadas para novos contribuidores

## Ambiente de desenvolvimento

### Pré-requisitos

- **Node.js** >= 20
- **pnpm** (gerenciador de pacotes)

### Setup

```bash
# Clone o seu fork
git clone https://github.com/SEU_USUARIO/lexato-desktop.git
cd lexato-desktop

# Instale as dependências
pnpm install

# Configure as variáveis de ambiente
cp .env.example .env
# Edite o .env com seus valores (consulte .env.example para detalhes)

# Execute em modo desenvolvimento
pnpm dev
```

### Comandos úteis

```bash
# Build completo
pnpm build

# Executar testes
pnpm test

# Lint
pnpm lint

# Formatação
pnpm format
```

## Padrões de código

### TypeScript

- Modo **strict** habilitado — sem `any` implícito, sem asserções desnecessárias
- Tipagem explícita em parâmetros de funções e retornos de funções públicas
- Interfaces para contratos entre módulos, types para uniões e utilitários
- Funções pequenas com responsabilidade única e nomes descritivos

### ESLint

O projeto utiliza ESLint com regras configuradas para TypeScript e React. Execute `pnpm lint` antes de submeter alterações e corrija todos os avisos e erros reportados.

### Prettier

A formatação é gerenciada pelo Prettier. Execute `pnpm format` para formatar o código automaticamente. A configuração está definida no repositório e não deve ser alterada sem discussão prévia.

### Boas práticas

- Prefira `const` sobre `let`; evite `var`
- Trate erros explicitamente — nunca silencie exceções
- Prefira early return para reduzir aninhamento
- Documente funções públicas com JSDoc (`@param`, `@returns`, `@throws`)
- Comentários explicam o "porquê", não o "o quê"

## Commits

### Conventional Commits (obrigatório)

Todas as mensagens de commit devem seguir o padrão [Conventional Commits](https://www.conventionalcommits.org/pt-br/):

```
<tipo>(escopo): descrição curta
```

### Tipos permitidos

| Tipo | Uso |
|------|-----|
| `feat` | Nova funcionalidade |
| `fix` | Correção de bug |
| `docs` | Alteração em documentação |
| `chore` | Tarefas de manutenção (dependências, configs) |
| `refactor` | Refatoração sem mudança de comportamento |
| `test` | Adição ou correção de testes |

### Exemplos

```
feat(capture): adicionar suporte a captura de áudio
fix(upload): corrigir timeout em conexões lentas
docs(readme): atualizar instruções de build
chore(deps): atualizar electron para v30
refactor(ipc): simplificar validação de canais
test(forensic): adicionar testes para merkle tree
```

### Regras

- Descrição em letras minúsculas, sem ponto final
- Limite de 72 caracteres na primeira linha
- Corpo do commit opcional para contexto adicional
- Referência a issues quando aplicável: `fix(auth): corrigir logout (#42)`

## Pull Requests

### Processo de submissão

1. Garanta que sua branch está atualizada com `main`
2. Verifique que todos os testes passam localmente
3. Execute o lint e corrija problemas
4. Abra o PR com título seguindo Conventional Commits
5. Preencha a descrição do PR com:
   - Resumo das alterações
   - Motivação e contexto
   - Como testar
   - Issues relacionadas

### Revisão

- Todo PR requer pelo menos uma aprovação antes do merge
- Revisores podem solicitar alterações — responda ou discuta cada comentário
- O CI deve passar completamente (lint, testes, build)
- Mantenha o PR focado — PRs menores são revisados mais rapidamente

### CI (Integração Contínua)

O pipeline de CI executa automaticamente:

- Lint (ESLint)
- Formatação (Prettier)
- Testes unitários
- Build completo

PRs com falhas no CI não serão aceitos até que os problemas sejam resolvidos.

## Segurança

### Regras obrigatórias

- **Nunca inclua credenciais, tokens ou chaves no código-fonte**
- **Nunca faça commit de arquivos `.env` com valores reais**
- Use o arquivo `.env.example` como referência para variáveis de ambiente necessárias
- Valores sensíveis devem ser carregados exclusivamente de variáveis de ambiente em tempo de execução
- Se precisar adicionar uma nova variável de ambiente, atualize o `.env.example` com um placeholder e comentário explicativo

### Reportar vulnerabilidades

Se você identificar uma vulnerabilidade de segurança durante sua contribuição, **não abra uma issue pública**. Consulte o [SECURITY.md](./SECURITY.md) para instruções de reporte responsável.

## Código de conduta

Este projeto adota o [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/) como código de conduta. Ao participar, espera-se que todos os contribuidores sigam estes princípios de respeito mútuo e colaboração construtiva.

Comportamentos inaceitáveis podem ser reportados para: **security@example.com**

## Licença

Ao contribuir com este projeto, você concorda que suas contribuições serão licenciadas sob a mesma licença do projeto ([AGPL-3.0-only](./LICENSE)).
