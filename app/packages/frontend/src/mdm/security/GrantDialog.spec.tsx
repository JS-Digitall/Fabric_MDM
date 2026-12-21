import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { GrantDialog } from './GrantDialog';
import { customer, grant } from './testing';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

function serve(values: { code: string; name: string | null }[], save: unknown = { ok: true, value: grant({ id: 'n1' }) }) {
  mdmMock.mockImplementation((async (name: string) => (name === 'listScopeValues' ? values : save)) as never);
}

describe('GrantDialog', () => {
  beforeEach(() => mdmMock.mockReset());

  it('sends a normalized grant with the picked scope value', async () => {
    serve([{ code: 'EMEA', name: 'Europe' }, { code: 'APAC', name: null }]);
    const onSaved = vi.fn();
    const { container } = render(<GrantDialog modelCode="crm" entity={customer()} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: '  Ann@Example.com ' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'approver' } });
    const scope = await screen.findByLabelText('region');
    await screen.findByRole('option', { name: 'Europe (EMEA)' });
    fireEvent.change(scope, { target: { value: 'EMEA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(mdmMock).toHaveBeenCalledWith('listScopeValues', { modelCode: 'crm', entityCode: 'Customer', dimension: 1 });
    expect(mdmMock).toHaveBeenCalledWith('grantAccess', {
      userEmail: 'ann@example.com', role: 'approver', modelCode: 'crm', entityCode: 'Customer', scopes: ['EMEA', null, null],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('clears the scopes of a global grant', async () => {
    serve([]);
    render(<GrantDialog modelCode={null} entity={null} grant={grant({ id: 'g1', modelCode: null, entityCode: null, scopes: ['EMEA', null, null] })} onClose={vi.fn()} onSaved={vi.fn()} />);
    // Scopes on a global grant still limit rows today, so dropping them widens access: say so before saving.
    expect(screen.getByText('Saving removes the scopes EMEA: this grant will cover all rows.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mdmMock).toHaveBeenCalledWith('updateAccess', expect.objectContaining({ id: 'g1', scopes: [null, null, null] }));
  });

  it('says that scopes of a model-wide grant apply per entity', () => {
    serve([]);
    render(<GrantDialog modelCode="crm" entity={null} grant={grant({ id: 'g2', entityCode: null, scopes: ['EMEA', null, null] })} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('Scopes on this grant are kept; they apply per entity.')).toBeVisible();
  });

  it('uses a code field when the dimension has more than 200 values', async () => {
    serve(Array.from({ length: 201 }, (_, i) => ({ code: `R${i}`, name: null })));
    render(<GrantDialog modelCode="crm" entity={customer()} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('region').tagName).toBe('INPUT'));
  });

  it('has no scope controls for a model-wide grant', () => {
    render(<GrantDialog modelCode="crm" entity={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.queryByLabelText('region')).toBeNull();
    expect(mdmMock).not.toHaveBeenCalled();
  });

  it('edits a grant and shows the last-admin refusal as a form error', async () => {
    serve([], { ok: false, errors: [{ field: null, code: 'lastAdmin', message: 'CRM needs at least one administrator.' }] });
    render(<GrantDialog modelCode="crm" entity={null} grant={grant({ id: 'g9', role: 'administrator', entityCode: null })} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('Email')).toHaveValue('ann@example.com');
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'steward' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('CRM needs at least one administrator.');
    expect(mdmMock).toHaveBeenCalledWith('updateAccess', expect.objectContaining({ id: 'g9', role: 'steward', entityCode: null, scopes: [null, null, null] }));
  });
});
