import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoadingState } from './states';

describe('LoadingState', () => {
  afterEach(() => vi.useRealTimers());

  it('stays blank for fast loads, so quick switches do not flash', () => {
    vi.useFakeTimers();
    render(<LoadingState label="Loading member…" />);
    expect(screen.queryByText('Loading member…')).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByText('Loading member…')).toBeVisible();
  });
});
