import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const nav = vi.hoisted(() => {
  const state = { search: '', pathname: '/candidates' };
  const router = { push: vi.fn(), replace: vi.fn() };
  return { state, router };
});
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.state.search),
  useRouter: () => nav.router,
  usePathname: () => nav.state.pathname,
}));

import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';

afterEach(() => {
  nav.router.push.mockReset();
  nav.router.replace.mockReset();
  nav.state.search = '';
});

describe('useListUrlState', () => {
  it('reads the state from the URL with safe defaults', () => {
    nav.state.search = 'page=x&fit=strong&stage=reported';
    const { result } = renderHook(() => useListUrlState({ defaultView: 'group' }));
    expect(result.current.state).toMatchObject({ page: 1, fit: ['strong'], stage: 'reported', view: 'group' });
  });

  it('pushes a filter change with page=1 and no scroll jump', () => {
    nav.state.search = 'page=3&tab=history';
    const { result } = renderHook(() => useListUrlState());
    act(() => result.current.set({ fit: 'good' }));
    expect(nav.router.push).toHaveBeenCalledWith('/candidates?page=1&tab=history&fit=good', { scroll: false });
  });

  it('replaces instead of pushing when asked (typing)', () => {
    const { result } = renderHook(() => useListUrlState());
    act(() => result.current.set({ q: 'nguy' }, { replace: true }));
    expect(nav.router.replace).toHaveBeenCalledWith('/candidates?q=nguy&page=1', { scroll: false });
    expect(nav.router.push).not.toHaveBeenCalled();
  });

  it('does nothing when the URL would not change', () => {
    nav.state.search = 'page=1';
    const { result } = renderHook(() => useListUrlState());
    act(() => result.current.set({ q: '' }));
    expect(nav.router.push).not.toHaveBeenCalled();
  });
});

describe('usePageClamp', () => {
  it('moves to the last page when the data shrank under the current page', () => {
    const set = vi.fn();
    renderHook(() => usePageClamp(5, 2, set));
    expect(set).toHaveBeenCalledWith({ page: 2 }, { replace: true, resetPage: false });
  });

  it('leaves empty results and valid pages alone', () => {
    const set = vi.fn();
    renderHook(() => usePageClamp(3, 0, set));
    renderHook(() => usePageClamp(2, 2, set));
    renderHook(() => usePageClamp(2, undefined, set));
    expect(set).not.toHaveBeenCalled();
  });
});

describe('settledTotalPages', () => {
  it("ignores the previous filter's page while it is only a placeholder", () => {
    expect(settledTotalPages({ data: { totalPages: 2 }, isPlaceholderData: true })).toBeUndefined();
    expect(settledTotalPages({ data: { totalPages: 2 }, isPlaceholderData: false })).toBe(2);
    expect(settledTotalPages({ data: undefined, isPlaceholderData: false })).toBeUndefined();
  });
});
