import { act, fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InlineConfirm } from './inline-confirm';

const setup = () => {
  const onConfirm = vi.fn();
  const r = render(<InlineConfirm label="Retire" question="Retire permanently?" confirmLabel="Retire" onConfirm={onConfirm} />);
  return { onConfirm, ...r };
};

describe('InlineConfirm', () => {
  afterEach(() => vi.useRealTimers());

  it('asks first, focuses Cancel, and confirms once', async () => {
    const { onConfirm, container } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('Retire permanently?')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('Escape cancels', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByText('Retire permanently?')).toBeNull();
  });

  it('waits while focus is inside, with no time limit', () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText('Retire permanently?')).toBeVisible();
  });

  it('withdraws when focus leaves the question', () => {
    render(<><InlineConfirm label="Retire" question="Retire permanently?" confirmLabel="Retire" onConfirm={() => {}} /><button type="button">Elsewhere</button></>);
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    fireEvent.focusOut(screen.getByRole('button', { name: 'Cancel' }), { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    expect(screen.queryByText('Retire permanently?')).toBeNull();
  });

  it('pressing the mouse on Confirm does not take focus away first (Safari does not focus clicked buttons)', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Retire' }))).toBe(false); // default prevented: no blur
  });

  it('puts focus back on the trigger after Confirm', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(screen.getByRole('button', { name: 'Retire' })).toHaveFocus();
  });
});
