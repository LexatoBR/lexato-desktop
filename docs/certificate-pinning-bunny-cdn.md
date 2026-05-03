# Certificate Pinning - CDN (Let's Encrypt)

Documento de referencia para os fingerprints SPKI (Subject Public Key Info) SHA-256
dos certificados SSL servidos pela Pull Zone CDN para os dominios do Lexato Desktop.

Requisitos: 7.3, 7.4, 7.5

## Cadeia de Certificados

Ambos os dominios usam certificados Let's Encrypt ECDSA (P-256) emitidos automaticamente
pela Pull Zone CDN. A cadeia e:

```
Leaf (ECDSA P-256) -> Intermediario Let's Encrypt E7/E8 (ECDSA P-384) -> ISRG Root X1 (RSA 4096)
```

Os intermediarios E5-E8 sao ECDSA e podem tambem encadear via ISRG Root X2 (ECDSA).
O pinning deve incluir ambos os roots como backup.

## Fingerprints Extraidos (2026-04-01)

### your-update-domain.example.com

| Nivel | Subject | SPKI SHA-256 (base64) |
|---|---|---|
| Leaf | CN=your-update-domain.example.com | `uWSQuU/A6S5Ad9ZdUytSClZrDSnZ65wR73C128mD4dE=` |
| Intermediario | CN=E7 (Let's Encrypt) | `y7xVm0TVJNahMr2sZydE2jQH8SquXV9yLF9seROHHHU=` |
| Root | CN=ISRG Root X1 | `C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=` |
| Root (ECDSA) | CN=ISRG Root X2 | `diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI=` |

- Emissor: Let's Encrypt E7
- Validade: 2026-03-31 a 2026-06-29
- Algoritmo: ECDSA P-256 (leaf), ECDSA P-384 (intermediario)

### your-releases-domain.example.com

| Nivel | Subject | SPKI SHA-256 (base64) |
|---|---|---|
| Leaf | CN=your-releases-domain.example.com | `uSjoRf//ZBvjjsYr1lsFKAHu9oajydgStgyfZb0jrZA=` |
| Intermediario | CN=E8 (Let's Encrypt) | `iFvwVyJSxnQdyaUvUERIf+8qk7gRze3612JMwoO3zdU=` |
| Root | CN=ISRG Root X1 | `C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=` |
| Root (ECDSA) | CN=ISRG Root X2 | `diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI=` |

- Emissor: Let's Encrypt E8
- Validade: 2026-03-31 a 2026-06-29
- Algoritmo: ECDSA P-256 (leaf), ECDSA P-384 (intermediario)

## Estrategia de Pinning Recomendada

Para o `certificate-pinning-manager.ts`, usar os seguintes pins:

1. Pin primario: intermediarios E7 e E8 (ambos, pois os dominios usam intermediarios diferentes)
2. Pin backup: ISRG Root X1 e ISRG Root X2 (resiliencia a rotacao de intermediarios)

NAO pinar o leaf certificate — ele rotaciona a cada 90 dias (Let's Encrypt).

### Pins para certificate-pinning-manager.ts

```typescript
// your-update-domain.example.com
{
  hostname: 'your-update-domain.example.com',
  sha256Fingerprints: [
    // Pins primarios — intermediarios Let's Encrypt E5-E8 (ECDSA)
    // CDN pode usar qualquer um na renovacao do certificado
    'sha256/NYbU7PBwV4y9J67c4guWTki8FJ+uudrXL0a4V4aRcrg=', // E5
    'sha256/0Bbh/jEZSKymTy3kTOhsmlHKBB32EDu1KojrP3YfV9c=', // E6
    'sha256/y7xVm0TVJNahMr2sZydE2jQH8SquXV9yLF9seROHHHU=', // E7 (atual)
    'sha256/iFvwVyJSxnQdyaUvUERIf+8qk7gRze3612JMwoO3zdU=', // E8
    // Backup pins — root CAs ISRG (resiliencia a rotacao de intermediarios)
    'sha256/C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=', // ISRG Root X1
    'sha256/diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI=', // ISRG Root X2
  ],
}

// your-releases-domain.example.com
{
  hostname: 'your-releases-domain.example.com',
  sha256Fingerprints: [
    // Pins primarios — intermediarios Let's Encrypt E5-E8 (ECDSA)
    // CDN pode usar qualquer um na renovacao do certificado
    'sha256/NYbU7PBwV4y9J67c4guWTki8FJ+uudrXL0a4V4aRcrg=', // E5
    'sha256/0Bbh/jEZSKymTy3kTOhsmlHKBB32EDu1KojrP3YfV9c=', // E6
    'sha256/y7xVm0TVJNahMr2sZydE2jQH8SquXV9yLF9seROHHHU=', // E7
    'sha256/iFvwVyJSxnQdyaUvUERIf+8qk7gRze3612JMwoO3zdU=', // E8 (atual)
    // Backup pins — root CAs ISRG (resiliencia a rotacao de intermediarios)
    'sha256/C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=', // ISRG Root X1
    'sha256/diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI=', // ISRG Root X2
  ],
}
```

### Nota sobre intermediarios E5-E8

Let's Encrypt opera 4 intermediarios ECDSA (E5, E6, E7, E8) que compartilham a mesma
chave publica em pares: E5/E6 usam uma chave, E7/E8 usam outra. Portanto:

- E7 e E8 tem SPKI hashes DIFERENTES (chaves publicas distintas)
- CDN pode renovar certificados usando qualquer intermediario E5-E8
- Incluir ambos E7 e E8 nos pins garante resiliencia a essa alternancia

Para cobertura completa dos 4 intermediarios, os SPKI hashes sao:
- E5: `NYbU7PBwV4y9J67c4guWTki8FJ+uudrXL0a4V4aRcrg=`
- E6: `0Bbh/jEZSKymTy3kTOhsmlHKBB32EDu1KojrP3YfV9c=`
- E7: `y7xVm0TVJNahMr2sZydE2jQH8SquXV9yLF9seROHHHU=`
- E8: `iFvwVyJSxnQdyaUvUERIf+8qk7gRze3612JMwoO3zdU=`

Cada intermediario tem sua propria chave publica (SPKI hashes distintos).

## Processo de Atualizacao Futura

Quando os certificados forem renovados (a cada ~90 dias), os fingerprints do leaf mudam
mas os intermediarios e roots permanecem estaveis. Caso Let's Encrypt mude de intermediario:

### 1. Extrair SPKI hash do leaf (informativo, não usado no pinning)

```bash
echo | openssl s_client -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64
```

### 2. Extrair SPKI hash do intermediario (pin primario)

```bash
echo | openssl s_client -showcerts -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | awk 'BEGIN{n=0} /BEGIN CERTIFICATE/{n++} n==2{p=1} p{print} /END CERTIFICATE/&&p{p=0}' \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -binary \
  | openssl enc -base64
```

### 3. Verificar informacoes do intermediario

```bash
echo | openssl s_client -showcerts -connect HOSTNAME:443 -servername HOSTNAME 2>/dev/null \
  | awk 'BEGIN{n=0} /BEGIN CERTIFICATE/{n++} n==2{p=1} p{print} /END CERTIFICATE/&&p{p=0}' \
  | openssl x509 -noout -subject -issuer -dates
```

### 4. Extrair SPKI hash do root (se necessario)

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

Substituir HOSTNAME por `your-update-domain.example.com` ou `your-releases-domain.example.com`.

## Historico de Alteracoes

| Data | Evento | Detalhes |
|---|---|---|
| 2026-04-01 | Extracao inicial | Migrado de Amazon RSA 2048 M01 para Let's Encrypt E7/E8 (CDN) |
