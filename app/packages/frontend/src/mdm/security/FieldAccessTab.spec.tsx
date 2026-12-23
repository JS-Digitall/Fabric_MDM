import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldRule, Role } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { FieldAccessTab } from './FieldAccessTab';
import { customer } from './testing';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const ROLES: Role[] = ['administrator', 'steward', 'requestor', 'approver', 'readonly'];
const WRITERS: Role[] = ['administrator', 'steward', 'requestor'];
// The server's defaults: write for the roles that save or submit, read for the rest; one override.
const rules: FieldRule[] = ['region', 'revenue', 'segment', 'founded'].flatMap((a) => ROLES.map((role) => ({
  attributeCode: a, role, access: a === 'revenue' && role === 'readonly' ? 'none' as const : WRITERS.includes(role) ? 'write' as const : 'read' as const,
  isDefault: !(a === 'revenue' && role === 'readonly'),
})));

function serve() {
  mdmMock.mockImplementation((async (name: string) => (name === 'getFieldAccess' ? rules : { ok: true, value: null })) as never);
}

const updates = () => mdmMock.mock.calls.filter(([n]) => n === 'updateAttribute').map(([, input]) => input);

describe('FieldAccessTab', () => {
  beforeEach(() => mdmMock.mockReset());

  it('offers no write for read-only roles, and sets or resets a rule', async () => {
    serve();
    const { container } = render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={vi.fn()} />);
    const cell = await screen.findByLabelText('Revenue, Read-only');
    expect(cell).toHaveValue('none');
    expect([...(cell as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'none', 'read']);
    expect([...(screen.getByLabelText('Revenue, Steward') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'none', 'read', 'write']);
    expect(screen.getByLabelText('Revenue, Steward')).toHaveValue('');
    const requestor = screen.getByLabelText('Revenue, Requestor') as HTMLSelectElement;
    expect([...requestor.options].map((o) => o.value)).toEqual(['', 'none', 'read', 'write']);
    expect(requestor.options[0]).toHaveTextContent('Default (Write)');
    fireEvent.change(cell, { target: { value: '' } });
    expect(mdmMock).toHaveBeenCalledWith('setFieldAccess', { modelCode: 'crm', entityCode: 'Customer', attributeCode: 'revenue', role: 'readonly', access: null });
    fireEvent.change(screen.getByLabelText('Segment, Steward'), { target: { value: 'write' } });
    expect(mdmMock).toHaveBeenCalledWith('setFieldAccess', { modelCode: 'crm', entityCode: 'Customer', attributeCode: 'segment', role: 'steward', access: 'write' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the chosen value while saving', async () => {
    let finish = () => {};
    const saving = new Promise((resolve) => { finish = () => resolve({ ok: true, value: null }); });
    mdmMock.mockImplementation(((name: string) => (name === 'getFieldAccess' ? Promise.resolve(rules) : saving)) as never);
    render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={vi.fn()} />);
    const cell = await screen.findByLabelText('Segment, Steward');
    fireEvent.change(cell, { target: { value: 'read' } });
    expect(cell).toHaveValue('read');
    expect(cell).toHaveAttribute('aria-busy', 'true');
    finish();
    await waitFor(() => expect(cell).not.toHaveAttribute('aria-busy'));
  });

  it('an error names its cell and leaves the errors of others', async () => {
    mdmMock.mockImplementation((async (name: string, input?: { attributeCode?: string }) => {
      if (name === 'getFieldAccess') return rules;
      return input?.attributeCode === 'segment' ? { ok: false, errors: [{ field: null, code: 'invalid', message: 'Not allowed' }] } : { ok: true, value: null };
    }) as never);
    render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Segment, Steward'), { target: { value: 'read' } });
    expect(await screen.findByText('Segment, Steward: Not allowed')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Revenue, Steward'), { target: { value: 'read' } });
    await waitFor(() => expect(mdmMock.mock.calls.filter(([n]) => n === 'getFieldAccess').length).toBeGreaterThan(1));
    expect(screen.getByText('Segment, Steward: Not allowed')).toBeVisible();
  });

  it('marks a field sensitive, but not a scope attribute', async () => {
    serve();
    const onChanged = vi.fn();
    render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={onChanged} />);
    const region = await screen.findByRole('checkbox', { name: 'Sensitive: region' });
    expect(region).toBeDisabled();
    expect(region).toHaveAccessibleDescription('Scope attributes cannot be sensitive.');
    const box = screen.getByRole('checkbox', { name: 'Sensitive: Revenue' });
    fireEvent.click(box);
    const dialog = screen.getByRole('dialog', { name: 'Mark Revenue as sensitive?' });
    expect(dialog).toHaveTextContent("Its values are removed from every published release, including committed model versions. This can't be undone.");
    // The browser focuses the first control of a modal dialog.
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Mark as sensitive']);
    expect(box).not.toBeChecked();
    expect(updates()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as sensitive' }));
    expect(updates()).toEqual([{ modelCode: 'crm', entityCode: 'Customer', code: 'revenue', isSensitive: true }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box).not.toBeChecked(); // until the saved entity arrives
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(mdmMock.mock.calls.filter(([n]) => n === 'getFieldAccess')).toHaveLength(2);
    expect(updates()).toHaveLength(1);
  });

  it.each([
    ['Cancel', (d: HTMLElement) => fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }))],
    ['Escape', (d: HTMLElement) => fireEvent(d, new Event('cancel', { cancelable: true }))],
  ])('%s leaves the field as it is and returns to its checkbox', async (_, dismiss) => {
    serve();
    render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={vi.fn()} />);
    const box = await screen.findByRole('checkbox', { name: 'Sensitive: Revenue' });
    fireEvent.click(box);
    dismiss(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(updates()).toEqual([]);
    expect(box).not.toBeChecked();
    expect(box).toHaveFocus();
  });

  it('turning sensitive off saves without asking', async () => {
    serve();
    const entity = customer();
    entity.attributes = entity.attributes.map((a) => (a.code === 'revenue' ? { ...a, isSensitive: true } : a));
    render(<FieldAccessTab modelCode="crm" entity={entity} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Sensitive: Revenue' }));
    expect(updates()).toEqual([{ modelCode: 'crm', entityCode: 'Customer', code: 'revenue', isSensitive: false }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(mdmMock.mock.calls.filter(([n]) => n === 'getFieldAccess')).toHaveLength(2));
  });

  it.each([
    ['on', false, { ok: true, value: null }],
    ['off', true, { ok: false, errors: [{ field: null, code: 'invalid', message: 'Not allowed' }] }],
  ])('turning sensitive %s keeps focus and takes no click until the save ends', async (_, isSensitive, result) => {
    let finish = () => {};
    const saving = new Promise((resolve) => { finish = () => resolve(result); });
    mdmMock.mockImplementation(((name: string) => (name === 'getFieldAccess' ? Promise.resolve(rules) : saving)) as never);
    const entity = customer();
    entity.attributes = entity.attributes.map((a) => (a.code === 'revenue' ? { ...a, isSensitive } : a));
    render(<FieldAccessTab modelCode="crm" entity={entity} onChanged={vi.fn()} />);
    const box = await screen.findByRole('checkbox', { name: 'Sensitive: Revenue' });
    const act = () => {
      fireEvent.click(box);
      if (!isSensitive) fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as sensitive' }));
    };
    box.focus();
    act();
    expect(box).toHaveFocus();
    expect(box).toBeEnabled();
    expect(box).toHaveAttribute('aria-disabled', 'true');
    expect(box).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(box);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(updates()).toHaveLength(1);
    finish();
    await waitFor(() => expect(box).not.toHaveAttribute('aria-busy'));
    expect(box).not.toHaveAttribute('aria-disabled');
    act();
    expect(updates()).toHaveLength(2);
  });

  it('shows scope attributes with their fixed role defaults, and no access for a field without rules', async () => {
    mdmMock.mockImplementation((async (name: string) => (name === 'getFieldAccess' ? rules.filter((r) => r.attributeCode !== 'founded') : null)) as never);
    render(<FieldAccessTab modelCode="crm" entity={customer()} onChanged={vi.fn()} />);
    await screen.findByLabelText('Revenue, Read-only');
    const cells = (field: string) => within(screen.getAllByRole('row').find((r) => within(r).queryAllByRole('cell')[0]?.textContent === field)!)
      .getAllByRole('cell').slice(2).map((c) => c.textContent);
    expect(screen.queryByLabelText('region, Steward')).toBeNull();
    expect(cells('region')).toEqual(['Default (Write)', 'Default (Write)', 'Default (Write)', 'Default (Read)', 'Default (Read)']);
    expect(cells('Founded')).not.toContain('Read');
  });
});
