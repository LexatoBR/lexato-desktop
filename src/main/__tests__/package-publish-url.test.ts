/**
 * Teste unitário para validar a URL de publish no package.json.
 *
 * O electron-updater (provider genérico) concatena o nome do manifesto
 * (ex: `latest-mac.yml`) diretamente à URL base configurada em
 * `build.publish.url`. Sem trailing slash, a URL resultante fica
 * malformada (ex: `desktoplatest-mac.yml` em vez de `desktop/latest-mac.yml`).
 *
 * Este teste garante que a URL sempre termine com `/` para evitar regressão.
 *
 * **Validates: Requirements 2.1**
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

describe('package.json — build.publish.url', () => {
  const packageJsonPath = path.resolve(__dirname, '..', '..', '..', 'package.json');
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));

  it('deve terminar com "/" para evitar URL malformada no electron-updater', () => {
    const publishUrl: string = packageJson.build?.publish?.url;

    expect(publishUrl).toBeDefined();
    expect(publishUrl.endsWith('/')).toBe(true);
  });

  it('deve apontar para o domínio correto da CDN de update', () => {
    const publishUrl: string = packageJson.build?.publish?.url;

    expect(publishUrl).toContain('your-update-domain.example.com');
  });

  it('deve gerar URL válida ao concatenar nome do manifesto', () => {
    const publishUrl: string = packageJson.build?.publish?.url;
    const manifestos = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml'];

    for (const manifesto of manifestos) {
      const urlResolvida = publishUrl + manifesto;

      // Não deve conter segmento colado (ex: "desktoplatest-mac.yml")
      expect(urlResolvida).toContain(`/${manifesto}`);

      // Deve ser uma URL válida
      expect(() => new URL(urlResolvida)).not.toThrow();
    }
  });
});
