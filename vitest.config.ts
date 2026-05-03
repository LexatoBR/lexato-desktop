import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/__tests__/**/*.test.{ts,tsx}'],
    pool: 'forks',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts', 'src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/**/__mocks__/**', 'src/types/**'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
    server: {
      deps: {
        // Permite que vitest processe o módulo electron via mock
        inline: ['electron'],
      },
    },
  },
  resolve: {
    alias: {
      // Redireciona import de 'electron' para um stub vazio — os mocks reais ficam no vi.mock()
      electron: path.resolve(__dirname, 'src/main/__tests__/__mocks__/electron.ts'),
    },
  },
});
