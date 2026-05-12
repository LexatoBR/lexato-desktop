<p align="center">
  <a href="https://lexato.com.br">
    <img src="assets/icon.png" alt="Lexato Desktop" width="80" height="80" />
  </a>
</p>

<h1 align="center">Lexato Desktop</h1>

<p align="center">
  Plataforma de captura e certificação de evidências digitais com validade jurídica.<br/>
  Código aberto. Auditável. Admissível em juízo.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licença-AGPL--3.0--only-blue" alt="Licença" /></a>
  <img src="https://img.shields.io/badge/versão-1.0.47-green" alt="Versão" />
  <img src="https://img.shields.io/badge/plataforma-macOS-lightgrey" alt="macOS" />
  <img src="https://img.shields.io/badge/plataforma-Windows-lightgrey" alt="Windows" />
  <img src="https://img.shields.io/badge/plataforma-Linux-lightgrey" alt="Linux" />
  <img src="https://img.shields.io/badge/conformidade-ISO_27037-blue" alt="ISO 27037" />
  <img src="https://img.shields.io/badge/conformidade-LGPD-blue" alt="LGPD" />
  <img src="https://img.shields.io/badge/conformidade-ICP--Brasil-blue" alt="ICP-Brasil" />
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/sandbox-8_camadas-green" alt="Sandbox" /></a>
  <img src="https://img.shields.io/badge/Open%20Source-100%25-brightgreen" alt="Open Source" />
</p>

---

## O problema

Provas digitais perdem valor jurídico quando não há garantia de que foram preservadas sem alteração desde o momento da coleta. Capturas de tela comuns, gravações de vídeo e downloads de páginas web podem ser facilmente manipulados, e tribunais brasileiros têm rejeitado evidências digitais que não demonstram cadeia de custódia adequada.

## A solução

O Lexato Desktop é uma aplicação sandbox com fluxo totalmente controlado e auditado, projetada para capturar e certificar evidências digitais de forma que sejam admissíveis em processos judiciais. Cada evidência passa por um pipeline de integridade que garante autenticidade, imutabilidade e rastreabilidade desde o instante da captura até a apresentação em juízo.

**Palavras-chave:** evidências digitais, validade jurídica, certificação digital, cadeia de custódia, integridade forense, blockchain, criptografia pós-quântica, open source, captura de tela certificada, prova digital, ISO 27037, LGPD, ICP-Brasil.

---

## Por que Open Source?

A Lexato é o primeiro e único serviço de certificação digital de evidências no Brasil com código-fonte aberto.

A transparência é fundamental para a confiança em sistemas de certificação. Ao disponibilizar o código-fonte, permitimos:

- **Auditoria independente** por peritos judiciais e assistentes técnicos
- **Revisão por pesquisadores de segurança** e desenvolvedores da comunidade
- **Verificação pública** dos mecanismos de integridade forense
- **Validação da conformidade** com normas técnicas e legais

A abertura do código fortalece a confiança no sistema ao permitir que qualquer interessado verifique como as evidências são capturadas, protegidas e certificadas.

---

## Arquitetura de isolamento

O Lexato Desktop opera em um ambiente sandbox com 8 camadas de proteção. Nenhuma etapa do fluxo de captura é acessível a processos externos, e toda operação é registrada com timestamp verificável.

```mermaid
graph TB
    subgraph SANDBOX["Ambiente Sandbox Isolado"]
        direction TB
        A["Captura controlada<br/><i>Screenshot ou gravação de vídeo</i>"]
        B["Hash SHA-256 imediato<br/><i>Fingerprint da evidência no instante da coleta</i>"]
        C["Árvore de Merkle<br/><i>Integridade hierárquica do conjunto de evidências</i>"]
        D["Cadeia de custódia<br/><i>Registro imutável: quem, quando, o quê</i>"]
        E["Carimbo de tempo ICP-Brasil<br/><i>SERPRO, RFC 3161, fé pública</i>"]
        F["Registro multi-blockchain<br/><i>Polygon, Arbitrum, Optimism</i>"]
    end

    subgraph SECURITY["Camadas de Segurança"]
        direction TB
        S1["Certificate pinning<br/><i>Proteção contra interceptação</i>"]
        S2["Lockdown durante captura<br/><i>Scanner de processos ativo</i>"]
        S3["Sincronização NTP<br/><i>Timestamp independente do relógio local</i>"]
        S4["Assinatura pós-quântica<br/><i>ML-DSA-87 (FIPS 140-3)</i>"]
    end

    subgraph STORAGE["Armazenamento Imutável"]
        G["Amazon S3 Object Lock<br/><i>Modo Compliance (WORM)</i>"]
    end

    A --> B --> C --> D --> E --> F
    SECURITY -.->|"protege"| SANDBOX
    F --> G

    style SANDBOX fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style SECURITY fill:#0d1117,stroke:#f0883e,stroke-width:2px,color:#e6edf3
    style STORAGE fill:#0d1117,stroke:#58a6ff,stroke-width:2px,color:#e6edf3
```

---

## Fluxo de certificação

Cada evidência capturada pelo Lexato percorre um pipeline de certificação em 6 etapas, sem intervenção manual e sem possibilidade de alteração retroativa.

```mermaid
sequenceDiagram
    participant U as Operador
    participant L as Lexato Desktop
    participant N as Servidor NTP
    participant S as Armazenamento
    participant I as ICP-Brasil (SERPRO)
    participant B as Blockchain

    U->>L: Inicia captura
    L->>L: Ativa modo lockdown
    L->>N: Solicita timestamp verificável
    N-->>L: Timestamp NTP sincronizado
    L->>L: Captura + hash SHA-256 imediato
    L->>L: Constrói árvore de Merkle
    L->>L: Registra cadeia de custódia
    L->>I: Solicita carimbo de tempo RFC 3161
    I-->>L: Carimbo com fé pública
    L->>B: Ancora hash em multi-blockchain
    B-->>L: Confirmação de registro
    L->>S: Upload criptografado (AES-256)
    S-->>L: Armazenamento WORM confirmado
    L->>L: Desativa modo lockdown
    L-->>U: Certificado de evidência emitido
```

---

## Conformidade e padrões

| Norma / Lei | Aplicação |
|---|---|
| **ISO/IEC 27037** | Identificação, coleta, aquisição e preservação de evidências digitais |
| **Arts. 158-A a 158-F do CPP** | Cadeia de custódia digital (Pacote Anticrime, Lei 13.964/2019) |
| **Art. 369 do CPC/2015** | Admissibilidade de provas produzidas por qualquer meio legalmente admitido |
| **LGPD (Lei 13.709/2018)** | Proteção de dados pessoais e privacidade |
| **FIPS 140-3** | Assinatura digital pós-quântica ML-DSA-87, aprovada pelo NIST |
| **ICP-Brasil** | Carimbo de tempo RFC 3161 com fé pública (SERPRO) |
| **OWASP** | Boas práticas de segurança, incluindo certificate pinning |

---

## Proteção em profundidade

```mermaid
graph LR
    subgraph L1["Camada 1: Criptografia"]
        C1["TLS 1.3 em trânsito"]
        C2["AES-256 em repouso"]
        C3["ML-DSA-87 pós-quântica"]
    end

    subgraph L2["Camada 2: Ancoragem"]
        B1["Polygon"]
        B2["Arbitrum"]
        B3["Optimism"]
    end

    subgraph L3["Camada 3: Imutabilidade"]
        S1["S3 Object Lock WORM"]
    end

    subgraph L4["Camada 4: Rastreabilidade"]
        T1["Cadeia de custódia"]
        T2["IP + NTP + operador"]
    end

    subgraph L5["Camada 5: Fé pública"]
        I1["Carimbo ICP-Brasil"]
        I2["SERPRO RFC 3161"]
    end

    subgraph L6["Camada 6: Verificação"]
        V1["Auditoria pública"]
        V2["Hash + blockchain"]
    end

    L1 --> L2 --> L3 --> L4 --> L5 --> L6

    style L1 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style L2 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style L3 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style L4 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style L5 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
    style L6 fill:#0d1117,stroke:#00DEA5,stroke-width:2px,color:#e6edf3
```

---

## Fundamentação legal

As evidências certificadas pelo Lexato são admissíveis com base nos seguintes dispositivos:

- **Art. 369 do CPC/2015** — "As partes têm o direito de empregar todos os meios legais, bem como os moralmente legítimos, ainda que não especificados neste Código, para provar a verdade dos fatos em que se funda o pedido ou a defesa e influir eficazmente na convicção do juiz."

- **Arts. 158-A a 158-F do CPP** — Estabelecem a cadeia de custódia como conjunto de procedimentos para manter e documentar a história cronológica do vestígio, garantindo rastreabilidade e integridade.

- **Lei 12.965/2014 (Marco Civil da Internet)** — Estabelece princípios, garantias, direitos e deveres para o uso da Internet no Brasil, incluindo a preservação de registros de conexão e acesso.

---

## Desenvolvimento

### Pré-requisitos

- Node.js 20+
- pnpm

### Setup

```bash
pnpm install
```

### Comandos

```bash
# Build completo
pnpm build

# Executar testes
pnpm test

# Lint
pnpm lint

# Verificação de tipos
pnpm typecheck
```

### Estrutura do projeto

```
.
├── src/
│   ├── main/           # Processo principal (sandbox)
│   ├── renderer/       # Interface gráfica
│   └── shared/         # Código compartilhado
├── scripts/            # Automação e verificação
├── build/              # Configurações de empacotamento
├── assets/             # Recursos estáticos
├── docs/               # Documentação técnica
├── package.json
├── tsconfig.json
├── vite.config.ts
├── LICENSE
├── SECURITY.md
├── CONTRIBUTING.md
└── CHANGELOG.md
```

---

## Links

- [Site oficial](https://lexato.com.br)
- [Como funciona](https://lexato.com.br/como-funciona)
- [Segurança](https://lexato.com.br/seguranca)
- [Comparativo](https://lexato.com.br/comparativo)
- [Preços](https://lexato.com.br/precos)
- [Política de Privacidade](https://lexato.com.br/politica-de-privacidade)
- [Termos de Uso](https://lexato.com.br/termos-de-uso)

## Contribuição

Contribuições são bem-vindas. Consulte o [CONTRIBUTING.md](CONTRIBUTING.md) para diretrizes, padrões de código e fluxo de trabalho.

## Segurança

Para reportar vulnerabilidades, consulte o [SECURITY.md](SECURITY.md). Não abra issues públicas para vulnerabilidades.

## Licença

Este projeto é licenciado sob a [AGPL-3.0-only](LICENSE).

Copyright (c) 2025-2026 [Lexato](https://lexato.com.br). Todos os direitos reservados.

---

<p align="center">
  Desenvolvido com arquitetura sandbox de 8 camadas por <a href="https://lexato.com.br">Lexato</a><br/>
  Transparência, segurança e validade jurídica para evidências digitais no Brasil.
</p>
