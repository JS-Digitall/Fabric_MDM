import { act, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import { Popover } from './popover';

describe('Popover', () => {
  it('links trigger and labelled panel through popover="auto"', async () => {
    const { container } = render(
      <Popover label="Field help" trigger={(p) => <button type="button" {...p}>Help</button>}>Details</Popover>,
    );
    const trigger = screen.getByRole('button', { name: 'Help' });
    const panel = container.querySelector('[popover]') as HTMLElement;
    expect(panel).toHaveAttribute('popover', 'auto');
    expect(panel).toHaveAttribute('role', 'dialog');
    expect(panel).toHaveAttribute('aria-label', 'Field help');
    expect(trigger.getAttribute('popovertarget')).toBe(panel.id);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('places the panel below the trigger before it shows', () => {
    const { container } = render(
      <Popover label="Field help" trigger={(p) => <button type="button" {...p}>Help</button>}>Details</Popover>,
    );
    const panel = container.querySelector('[popover]') as HTMLElement;
    screen.getByRole('button', { name: 'Help' }).getBoundingClientRect = () => ({ bottom: 40, left: 12 }) as DOMRect;
    act(() => { panel.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' })); });
    expect(panel.style.inset).toBe('44px auto auto 12px');
    expect(screen.getByRole('button', { name: 'Help' })).toHaveAttribute('aria-expanded', 'true');
  });
});
