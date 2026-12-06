import { fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './dialog';

// jsdom has no showModal/close.
const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
const close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });

beforeEach(() => {
  showModal.mockClear(); close.mockClear();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = close;
});

const ui = (open: boolean, onClose = () => {}) => (
  <><button type="button">Opener</button><Dialog open={open} onClose={onClose} title="Edit access" footer={<button type="button">Save</button>}>Body</Dialog></>
);

describe('Dialog', () => {
  it('opens modally and is named by its title', async () => {
    const { rerender, container } = render(ui(false));
    expect(showModal).not.toHaveBeenCalled();
    rerender(ui(true));
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Edit access' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('Escape (cancel) asks the owner to close instead of closing itself', () => {
    const onClose = vi.fn();
    render(ui(true, onClose));
    const ev = new Event('cancel', { cancelable: true });
    screen.getByRole('dialog').dispatchEvent(ev);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('a native close that React did not ask for reports onClose', () => {
    const onClose = vi.fn();
    const { rerender } = render(ui(true, onClose));
    screen.getByRole('dialog').dispatchEvent(new Event('close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(ui(false, onClose)); // closing from React must not report again
    screen.getByRole('dialog', { hidden: true }).dispatchEvent(new Event('close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a backdrop click closes, a click inside does not', () => {
    const onClose = vi.fn();
    render(ui(true, onClose));
    fireEvent.click(screen.getByText('Body'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the opener', () => {
    const { rerender } = render(ui(false));
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    rerender(ui(true));
    screen.getByRole('button', { name: 'Save' }).focus();
    rerender(ui(false));
    expect(close).toHaveBeenCalled();
    expect(opener).toHaveFocus();
  });
});
