# Certificate Pinning — Estratégia e Implementação

Documento de referência para a estratégia de certificate pinning utilizada no Lexato Desktop.
Descreve a abordagem de pinning por intermediários e roots (não leaf), os placeholders
para configuração e os comandos para extração de fingerprints SPKI.

> **Nota para operadores:** Os valores de fingerprint SPKI neste documento são placeholders.
> Você deve extrair e configurar os valores reais correspondentes à sua infraestrutura
> antes de utilizar o certificate pinning em produção. Consulte a seção
> "Processo de Extração de Fingerprints" para obter os comandos necessários.

## Cadeia de Certificados

A cadeia típica de certificados Let's Encrypt ECDSA é:

```
Leaf (ECDSA P-256) -> Intermediário (ECDSA P-384) -> Root (RSA 4096 ou ECDSA)
```

Os intermediários Let's Encrypt E5-E8 são ECDSA e podem encadear via ISRG Root X1 (RSA)
ou ISRG Root X2 (ECDSA). O pinning deve incluir ambos os roots como backup.

## Estratégia de Pinning Recomendada

Para o `certificate-pinning-manager.ts`, a estratégia recomendada é:

1. **Pin primário**: intermediários Let's Encrypt E5-E8 (todos, pois a CA pode alternar entre eles na renovação)
2. **Pin backup**: ISRG Root X1 e ISRG Root X2 (resiliência a rotação de intermediários)

**NÃO pinar o leaf certificate** — ele rotaciona a cada 90 dias (Let's Encrypt) e causaria
falhas frequentes de validação.

### Nota sobre intermediários E5-E8

Let's Encrypt opera 4 intermediários ECDSA (E5, E6, E7, E8) que possuem chaves públicas
distintas. Portanto:

- Cada intermediário tem seu próprio SPKI hash
- A CA pode renovar certificados usando qualquer intermediário E5-E8
- Incluir todos os 4 intermediários nos pins garante resiliência a essa alternância

### Pins para certificate-pinning-manager.ts

```typescript
// your-update-domain.example.com
{
  hostname: 'your-update-domain.example.com',
  sha256Fingerprints: [
    // Pins primários — intermediários Let's Encrypt E5-E8 (ECDSA)
    // A CDN pode usar qualquer um na renovação do certificado
    'sha256/YOUR_INTERMEDIATE_E5_SPKI_HASH_HERE', // E5
    'sha256/YOUR_INTERMEDIATE_E6_SPKI_HASH_HERE', // E6
    'sha256/YOUR_INTERMEDIATE_E7_SPKI_HASH_HERE', // E7
    'sha256/YOUR_INTERMEDIATE_E8_SPKI_HASH_HERE', // E8
    // Backup pins — root CAs ISRG (resiliência a rotação de intermediários)
    'sha256/YOUR_ISRG_ROOT_X1_SPKI_HASH_HERE', // ISRG Root X1
    'sha256/YOUR_ISRG_ROOT_X2_SPKI_HASH_HERE', // ISRG Root X2
  ],
}

// your-releases-domain.example.com
{
  hostname: 'your-releases-domain.example.com',
  sha256Fingerprints: [
    // Pins primários — intermediários Let's Encrypt E5-E8 (ECDSA)
    // A CDN pode usar qualquer um na renovação do certificado
    'sha256/YOUR_INTERMEDIATE_E5_SPKI_HASH_HERE', // E5
    'sha256/YOUR_INTERMEDIATE_E6_SPKI_HASH_HERE', // E6
    'sha256/YOUR_INTERMEDIATE_E7_SPKI_HASH_HERE', // E7
    'sha256/YOUR_INTERMEDIATE_E8_SPKI_HASH_HERE', // E8
    // Backup pins — root CAs ISRG (resiliência a rotação de intermediários)
    'sha256/YOUR_ISRG_ROOT_X1_SPKI_HASH_HERE', // ISRG Root X1
    'sha256/YOUR_ISRG_ROOT_X2_SPKI_HASH_HERE', // ISRG Root X2
  ],
}
```

## Processo de Extração de Fingerprints

Quando precisar extrair os fingerprints SPKI reais para sua infraestrutura, utilize
os comandos abaixo substituindo `HOSTNAME` pelo domínio desejado.

### 1. Extrair SPKI hash do leaf (informativo, não usado no pinning)

```bash
echo | openssl s_client -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64
```

### 2. Extrair SPKI hash do intermediário (pin primário)

```bash
echo | openssl s_client -showcerts -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | awk 'BEGIN{n=0} /BEGIN CERTIFICATE/{n++} n==2{p=1} p{print} /END CERTIFICATE/&&p{p=0}' \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64
```

### 3. Verificar informações do intermediário

```bash
echo | openssl s_client -showcerts -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | awk 'BEGIN{n=0} /BEGIN CERTIFICATE/{n++} n==2{p=1} p{print} /END CERTIFICATE/&&p{p=0}' \
  | openssl x509 -noout -subject -issuer -dates
```

### 4. Extrair SPKI hash do root (se necessário)

```bash
# ISRG Root X1
curl -s https://letsencrypt.org/certs/isrg-root-x1-cross-signed.pem \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64

# ISRG Root X2
curl -s https://letsencrypt.org/certs/isrg-root-x2.pem \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64
```

## Processo de Atualização Futura

Quando os certificados forem renovados (a cada ~90 dias), os fingerprints do leaf mudam
mas os intermediários e roots permanecem estáveis. Caso a CA mude de intermediário:

1. Execute o comando de extração do intermediário (seção 2 acima) contra seu domínio
2. Compare o hash obtido com os pins configurados
3. Se for um novo intermediário, adicione o hash aos pins antes de remover o antigo
4. Mantenha sempre os root pins como backup

## Referências

- [Let's Encrypt — Chain of Trust](https://letsencrypt.org/certificates/)
- [OWASP — Certificate and Public Key Pinning](https://owasp.org/www-community/controls/Certificate_and_Public_Key_Pinning)
- [RFC 7469 — Public Key Pinning Extension for HTTP](https://datatracker.ietf.org/doc/html/rfc7469)
