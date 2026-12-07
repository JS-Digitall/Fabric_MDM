import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { OwnersEditor } from './OwnersEditor';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

describe('OwnersEditor', () => {
  beforeEach(() => mdmMock.mockReset());

  it('saves owners separated by commas or new lines', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: ['a@example.com', 'b@example.com', 'c@example.com'] });
    const onSaved = vi.fn();
    const { container } = render(<OwnersEditor modelCode="crm" entityCode="Customer" owners={['a@example.com']} onSaved={onSaved} />);
    const box = screen.getByLabelText('Owners');
    expect(box).toHaveValue('a@example.com');
    fireEvent.change(box, { target: { value: 'a@example.com, b@example.com\n\n c@example.com ,' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save owners' }));
    expect(mdmMock).toHaveBeenCalledWith('setOwners', { modelCode: 'crm', entityCode: 'Customer', owners: ['a@example.com', 'b@example.com', 'c@example.com'] });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a refusal', async () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [{ field: 'owners', code: 'invalid', message: 'Not an email: x' }] });
    render(<OwnersEditor modelCode="crm" entityCode={null} owners={[]} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Owners'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save owners' }));
    expect(await screen.findByText('Not an email: x')).toBeVisible();
  });
});
