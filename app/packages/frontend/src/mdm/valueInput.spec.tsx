import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { catalogFixture } from './fixtures';
import { ValueInput } from './valueInput';

const revenue = catalogFixture().models[0].entities[1].attributes.find((a) => a.code === 'revenue')!;

describe('ValueInput', () => {
  it('keeps a 38-digit decimal exactly as typed', () => {
    const onChange = vi.fn();
    render(<ValueInput id="r" attr={revenue} value={null} onChange={onChange} />);
    const v = '1234567890123456789012345678901234.5678';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: v } });
    expect(onChange).toHaveBeenCalledWith(v);
  });
});
