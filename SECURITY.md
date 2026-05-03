# Política de Segurança — Lexato Desktop

## Versões Suportadas

| Versão | Suportada |
|--------|-----------|
| 1.x (atual) | Sim |
| < 1.0 | Não |

Apenas a versão estável mais recente recebe correções de segurança. Recomendamos manter o aplicativo sempre atualizado.

## Modelo de Segurança do Lexato Desktop

O Lexato Desktop implementa uma arquitetura de segurança em camadas, projetada para proteger a integridade das evidências digitais capturadas e garantir o isolamento completo do ambiente de execução.

### Sandbox Isolada (Electron)

- **Context Isolation**: `contextIsolation: true` — o contexto do renderer é completamente isolado do processo principal, impedindo que scripts de páginas web acessem APIs do Node.js
- **Node Integration desabilitada**: `nodeIntegration: false` — nenhum código executado no renderer tem acesso direto ao Node.js
- **Preload scripts com API mínima**: apenas funções estritamente necessárias são expostas ao renderer via `contextBridge`, seguindo o princípio do menor privilégio

### Certificate Pinning

Todas as conexões de rede do aplicativo utilizam certificate pinning para certificados intermediários e roots. Isso impede ataques man-in-the-middle mesmo em cenários onde uma autoridade certificadora foi comprometida.

### Modo Lockdown (durante capturas)

Durante a captura de evidências, o sistema ativa um modo lockdown que inclui:

- **Scanner de processos**: monitora processos em execução para detectar ferramentas de manipulação
- **Bloqueio de interações externas**: impede que aplicações externas interfiram na captura em andamento

### Integridade Forense

- **SHA-256**: todos os arquivos de evidência são verificados por hash SHA-256
- **Árvore de Merkle**: estrutura hierárquica de hashes que garante integridade de conjuntos de evidências
- **Cadeia de custódia**: registro imutável de todas as operações realizadas sobre cada evidência (quem, quando, o quê)

### Sincronização Temporal

O aplicativo utiliza sincronização via NTP (Network Time Protocol) para garantir que todos os timestamps das evidências sejam precisos e verificáveis, independentemente do relógio local da máquina.

### ASAR Fuses

Os fuses do Electron são configurados para hardening da aplicação, impedindo modificações no pacote ASAR em tempo de execução e desabilitando funcionalidades desnecessárias que poderiam ser exploradas.

### Content Security Policy (CSP)

Uma CSP restritiva é aplicada no renderer, limitando as origens de scripts, estilos e conexões de rede exclusivamente ao necessário para o funcionamento do aplicativo.

## Reportar Vulnerabilidades

Se você descobriu uma vulnerabilidade de segurança no Lexato Desktop, agradecemos sua colaboração responsável.

### Canal de Reporte

Envie seu relatório para: **security@example.com**

**Não abra issues públicas para reportar vulnerabilidades de segurança.**

### O que incluir no relatório

- Descrição detalhada da vulnerabilidade
- Passos para reprodução
- Impacto potencial estimado
- Versão do aplicativo afetada
- Sistema operacional e versão
- Sugestão de correção (se houver)

### Prazos de Resposta

| Etapa | Prazo |
|-------|-------|
| Confirmação de recebimento | Até 5 dias úteis |
| Avaliação inicial | 14 dias |
| Correção (vulnerabilidades críticas) | 30 dias |
| Divulgação coordenada | Após correção publicada |

### Responsible Disclosure

Pedimos que você:

1. **Não divulgue publicamente** a vulnerabilidade antes que uma correção seja publicada
2. **Aguarde a confirmação** de recebimento antes de tomar qualquer outra ação
3. **Não acesse ou modifique** dados de outros usuários durante a investigação
4. **Não realize ataques de negação de serviço** (DoS/DDoS)
5. **Permita tempo razoável** para que a equipe desenvolva e teste a correção

A Lexato se compromete a manter comunicação transparente com o pesquisador durante todo o processo de correção.

## Escopo

### Coberto por esta política

- Código-fonte presente neste repositório
- Dependências diretas declaradas no `package.json`
- Comportamento do aplicativo desktop conforme distribuído
- Lógica de segurança (certificate pinning, lockdown, integridade forense)

### Não coberto por esta política

- Infraestrutura de produção da Lexato (servidores, bancos de dados, CDN)
- Serviços de terceiros utilizados pela plataforma (Supabase, AWS, Stripe)
- Vulnerabilidades em dependências transitivas já reportadas publicamente (CVEs conhecidos)
- Ataques de engenharia social
- Ataques físicos

Para vulnerabilidades na infraestrutura de produção ou serviços web da Lexato, entre em contato diretamente pelo mesmo e-mail informando que se trata de um componente fora do escopo deste repositório.


- [Política de Privacidade](https://lexato.com.br/politica-de-privacidade)
- [Termos de Uso](https://lexato.com.br/termos-de-uso)

## Reconhecimento

Pesquisadores que reportarem vulnerabilidades válidas e confirmadas serão reconhecidos publicamente (com consentimento) na documentação do projeto, a menos que prefiram permanecer anônimos.

O reconhecimento inclui:

- Menção no CHANGELOG da versão que contém a correção
- Crédito na seção de agradecimentos de segurança (quando criada)
- Referência ao pesquisador no advisory de segurança publicado

A Lexato valoriza a contribuição da comunidade de segurança e se compromete a tratar todos os reportes com seriedade e respeito.
