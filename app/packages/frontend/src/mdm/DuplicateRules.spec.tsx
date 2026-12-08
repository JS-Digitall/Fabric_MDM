import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { DuplicateRules } from './DuplicateRules';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const model = () => catalogFixture().models[0];
const customer = (x: Partial<EntityDto> = {}): EntityDto => ({
  ...model().entities.find((e) => e.code === 'Customer')!,
  duplicateRules: [{ id: 'r1', name: 'Same company', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }, { field: 'segment', method: 'normalized' }] }],
  ...x,
});
const setup = (entity = customer()) => {
  const onSaved = vi.fn();
  return { ...render(<DuplicateRules model={model()} entity={entity} onSaved={onSaved} />), onSaved };
};
const line = (n: number) => screen.getByRole('group', { name: `Rule field ${n}` });

describe('DuplicateRules', () => {
  beforeEach(() => mdmMock.mockReset());

  it('lists each rule as one line', async () => {
    const { container } = setup();
    expect(screen.getByRole('heading', { name: 'Duplicate rules' })).toBeVisible();
    expect(screen.getByText('Members that match any rule are flagged as possible duplicates. Nothing is blocked.')).toBeVisible();
    expect(screen.getByText('Same company: Name (Similar ≥ 85%) + Segment (Ignore case and punctuation)')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('adds a rule from the form', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: { id: 'r2', name: 'Same revenue', fields: [] } });
    const { container, onSaved } = setup(customer({ duplicateRules: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: ' Same revenue ' } });
    fireEvent.change(within(line(1)).getByLabelText('Field'), { target: { value: 'revenue' } });
    // a decimal can only match exactly
    expect(within(within(line(1)).getByLabelText('Method')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Exact']);
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fireEvent.change(within(line(2)).getByLabelText('Field'), { target: { value: 'name' } });
    fireEvent.change(within(line(2)).getByLabelText('Method'), { target: { value: 'fuzzy' } });
    fireEvent.change(within(line(2)).getByLabelText('Similarity %'), { target: { value: '90' } });
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(mdmMock).toHaveBeenCalledWith('saveDuplicateRule', {
      modelCode: 'crm', entityCode: 'Customer', name: 'Same revenue',
      fields: [{ field: 'revenue', method: 'exact' }, { field: 'name', method: 'fuzzy', threshold: 0.9 }],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.queryByLabelText('Rule name')).toBeNull();
  });

  it('edits a rule in place, keeping its id', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: { id: 'r1', name: 'Same company', fields: [] } });
    const { onSaved } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Same company' }));
    expect(screen.getByLabelText('Rule name')).toHaveValue('Same company');
    expect(within(line(1)).getByLabelText('Similarity %')).toHaveValue(85);
    fireEvent.click(within(line(2)).getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(mdmMock).toHaveBeenCalledWith('saveDuplicateRule', {
      modelCode: 'crm', entityCode: 'Customer', id: 'r1', name: 'Same company', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('shows Similarity % only for Similar, starting at 85', () => {
    setup(customer({ duplicateRules: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(within(line(1)).queryByLabelText('Similarity %')).toBeNull();
    fireEvent.change(within(line(1)).getByLabelText('Method'), { target: { value: 'fuzzy' } });
    expect(within(line(1)).getByLabelText('Similarity %')).toHaveValue(85);
    fireEvent.change(within(line(1)).getByLabelText('Method'), { target: { value: 'exact' } });
    expect(within(line(1)).queryByLabelText('Similarity %')).toBeNull();
  });

  it('deletes a rule after confirming', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: null });
    const { onSaved } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mdmMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule' }));
    expect(mdmMock).toHaveBeenCalledWith('deleteDuplicateRule', { modelCode: 'crm', entityCode: 'Customer', id: 'r1' });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('shows server errors on the field line and at the form foot', async () => {
    mdmMock.mockResolvedValue({ ok: false, errors: [
      { field: 'fields.0', code: 'invalid', message: 'Similar matching only works on text' },
      { field: null, code: 'invalid', message: 'At most 10 rules per entity' },
    ] });
    const { container, onSaved } = setup(customer({ duplicateRules: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText('At most 10 rules per entity')).toBeVisible();
    expect(within(line(1)).getByLabelText('Field')).toHaveAccessibleDescription('Similar matching only works on text');
    expect(onSaved).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });
});
