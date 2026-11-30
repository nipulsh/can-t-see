// Adds DOM matchers (toBeInTheDocument, ...) for renderer tests that opt into jsdom.
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';

// Testing Library only auto-unmounts when test globals are on; we import them explicitly instead.
afterEach(async () => {
  if (typeof document === 'undefined') return;
  const { cleanup } = await import('@testing-library/react');
  cleanup();
});
