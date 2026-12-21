import { fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AttributeForm } from './AttributeForm';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const renderForm = () => render(<AttributeForm catalog={catalogFixture()} modelCode="crm" entityCode="Customer" onAdded={vi.fn()} />);

describe('AttributeForm', () => {
  beforeEach(() => mdmMock.mockReset());

  it('shows precision and scale for decimals', async () => {
    const { container } = renderForm();
    expect(screen.queryByLabelText('Precision')).toBeNull();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'decimal' } });
    expect(screen.getByLabelText('Precision')).toBeVisible();
    expect(screen.getByLabelText('Scale')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists catalog entities as reference targets', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'reference' } });
    const target = screen.getByLabelText('Target entity');
    expect([...target.querySelectorAll('option')].map((o) => o.textContent)).toEqual(expect.arrayContaining(['CRM › Region', 'CRM › Customer']));
  });

  it('surfaces the server error for a mandatory attribute without default', async () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [{ field: 'defaultValue', code: 'required', message: 'Existing members need a value' }] });
    renderForm();
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'qty' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Quantity' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'int' } });
    fireEvent.click(screen.getByLabelText('Required'));
    fireEvent.click(screen.getByRole('button', { name: /add attribute/i }));
    expect(mdmMock).toHaveBeenCalledWith('addAttribute', expect.objectContaining({
      modelCode: 'crm', entityCode: 'Customer', attribute: expect.objectContaining({ code: 'qty', dataType: 'int', mandatory: true, defaultValue: null }),
    }));
    expect(await screen.findByLabelText('Default value')).toHaveAccessibleDescription('Existing members need a value Fills existing members');
  });

  it('marks an attribute sensitive', () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [] });
    renderForm();
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'salary' } });
    const sensitive = screen.getByLabelText('Sensitive');
    expect(sensitive).toHaveAccessibleDescription('Hidden from everyone until granted in Security.');
    fireEvent.click(sensitive);
    fireEvent.click(screen.getByRole('button', { name: /add attribute/i }));
    expect(mdmMock).toHaveBeenCalledWith('addAttribute', expect.objectContaining({ attribute: expect.objectContaining({ code: 'salary', isSensitive: true }) }));
  });

  it('does not offer Sensitive for a scope attribute', () => {
    const catalog = catalogFixture();
    catalog.models[0].entities[1].scopeAttrs = ['region', null, null];
    render(<AttributeForm catalog={catalog} modelCode="crm" entityCode="Customer" onAdded={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'Region' } });
    expect(screen.getByLabelText('Sensitive')).toBeDisabled();
    expect(screen.getByLabelText('Sensitive')).toHaveAccessibleDescription('A scope dimension cannot be sensitive.');
  });

  it('sends no reference target until one is chosen', () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [{ field: 'reference', code: 'reference', message: 'Choose an existing entity to reference' }] });
    renderForm();
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'parent' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'reference' } });
    fireEvent.click(screen.getByRole('button', { name: /add attribute/i }));
    expect(mdmMock).toHaveBeenCalledWith('addAttribute', expect.objectContaining({ attribute: expect.objectContaining({ reference: null }) }));
  });
});
