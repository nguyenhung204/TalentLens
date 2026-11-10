import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Global mock for @phosphor-icons/react to avoid EMFILE errors from loading
// thousands of real icon files. Rather than hand-maintaining a list of icon
// names (which goes stale every time a component picks a new icon — this was
// causing "No X export is defined" failures across the shell/sidebar/topbar
// suites), the mock is built from the package's own type declarations so
// every icon it ships is automatically covered.
//
// IMPORTANT: do not add a local `vi.mock('@phosphor-icons/react', ...)` in
// individual test files — a local mock shadows this global one entirely
// (Vitest mock resolution is last-one-wins per module, not merged), which is
// exactly how this list went stale before. If a test needs to find an icon,
// query by `data-testid="icon-<IconName>"` which every mocked icon renders.
function readPhosphorIconNames(): string[] {
  try {
    const setupDir = path.dirname(fileURLToPath(import.meta.url));
    const dtsPath = path.join(
      setupDir,
      'node_modules/@phosphor-icons/react/dist/index.d.ts',
    );
    const contents = readFileSync(dtsPath, 'utf-8');
    // Lines look like: export * from './csr/SidebarSimple';
    const names = [...contents.matchAll(/export \* from '\.\/csr\/([\w]+)'/g)].map(
      (m) => m[1],
    );
    return names;
  } catch {
    // If the package layout ever changes, fall back to an empty list —
    // individual tests can still override with their own vi.mock().
    return [];
  }
}

vi.mock('@phosphor-icons/react', () => {
  const createIcon = (name: string) => {
    const IconComponent = (props: Record<string, unknown>) =>
      React.createElement('span', {
        'data-testid': `icon-${name}`,
        'aria-hidden': 'true',
        ...props,
      });
    IconComponent.displayName = name;
    return IconComponent;
  };

  const mocked: Record<string, ReturnType<typeof createIcon>> = {};
  for (const name of readPhosphorIconNames()) {
    mocked[name] = createIcon(name);
  }
  return mocked;
});

// findBy*/waitFor default to 1 s, which a loaded machine (full suite, CI, a
// parallel job) overruns on the first render of a heavy page. A real failure
// still fails, just after 5 s instead of 1 s.
configure({ asyncUtilTimeout: 5000 });

// Testing Library only auto-unmounts when test globals are enabled, and this
// config keeps them off. Without this, every rendered tree (with its sockets,
// intervals and rAF loops) stayed mounted until the worker was torn down.
afterEach(() => {
  cleanup();
});
