import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { AttributeEditor } from './AttributeEditor';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const customer = (x: Partial<EntityDto> = {}): EntityDto => ({ ...catalogFixture().models[0].entities[1], ...x });
const ok = { ok: true as const, value: catalogFixture().models[0].entities[1].attributes[1] };

describe('AttributeEditor', () => {
  beforeEach(() => { mdmMock.mockReset(); }); // a returned function would run as teardown

  it('sends only the changed values', async () => {
    mdmMock.mockResolvedValue(ok);
    const onSaved = vi.fn();
    const { container } = render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'revenue' } });
    fireEvent.click(screen.getByLabelText('Mandatory'));
    fireEvent.click(screen.getByRole('button', { name: 'Save attribute' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAttribute', { modelCode: 'crm', entityCode: 'Customer', code: 'revenue', mandatory: true });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the size fields of the chosen type and sends a cleared default as null', () => {
    mdmMock.mockResolvedValue(ok);
    render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'segment' } });
    expect(screen.getByLabelText('Length')).toHaveValue('20');
    expect(screen.queryByLabelText('Precision')).toBeNull();
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Default value'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save attribute' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAttribute', { modelCode: 'crm', entityCode: 'Customer', code: 'segment', length: 40, defaultValue: null });
  });

  it('sends a mistyped length as typed, so the server refuses it instead of making the column unlimited', () => {
    mdmMock.mockResolvedValue(ok);
    render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'segment' } });
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '2O' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save attribute' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAttribute', expect.objectContaining({ length: '2O' }));
  });

  it('retires only after confirming', async () => {
    mdmMock.mockResolvedValue(ok);
    render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'founded' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
    expect(mdmMock).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Hide this attribute? Its values are kept.' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retire attribute' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAttribute', { modelCode: 'crm', entityCode: 'Customer', code: 'founded', retired: true });
  });

  it('restores a retired attribute', async () => {
    mdmMock.mockResolvedValue(ok);
    const { container } = render(<AttributeEditor modelCode="crm" entity={customer({ retired: [{ code: 'old', name: 'Old' }] })} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore Old' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAttribute', { modelCode: 'crm', entityCode: 'Customer', code: 'old', retired: false });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the refusal next to the form', async () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [{ field: 'mandatory', code: 'required', message: '3 members have no value' }] });
    render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'founded' } });
    fireEvent.click(screen.getByLabelText('Mandatory'));
    fireEvent.click(screen.getByRole('button', { name: 'Save attribute' }));
    expect(await screen.findByText('3 members have no value')).toBeVisible();
  });

  it('saves nothing when nothing changed', () => {
    render(<AttributeEditor modelCode="crm" entity={customer()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Attribute'), { target: { value: 'segment' } });
    expect(screen.getByRole('button', { name: 'Save attribute' })).toBeDisabled();
  });
});
