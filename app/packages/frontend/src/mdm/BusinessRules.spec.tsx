import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusinessRuleDto, EntityDto } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { BusinessRules } from './BusinessRules';
import { catalogFixture } from './fixtures';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const model = () => catalogFixture().models[0];
const customer = (x: Partial<EntityDto> = {}): EntityDto => ({ ...model().entities.find((e) => e.code === 'Customer')!, ...x });
const rule = (x: Partial<BusinessRuleDto> = {}): BusinessRuleDto => ({
  id: 'b1', name: 'Revenue needed', description: 'kept', enabled: true, priority: 10, updatedBy: 'a@example.com', updatedAt: '2026-12-01T00:00:00Z',
  definition: { when: { field: 'segment', op: 'eq', to: { value: 'Enterprise' } }, then: [{ kind: 'required', field: 'revenue' }], else: [], severity: 'error' },
  ...x,
});

type Calls = Record<string, (input: never) => unknown>;
function serve(rules: BusinessRuleDto[], more: Calls = {}) {
  mdmMock.mockImplementation((async (name: string, input: never) => {
    if (more[name]) return more[name](input);
    if (name === 'listBusinessRules') return { ok: true, value: rules };
    throw new Error(`unexpected ${name}`);
  }) as never);
}
const setup = (entity = customer()) => {
  const onSaved = vi.fn();
  return { ...render(<BusinessRules model={model()} entity={entity} onSaved={onSaved} />), onSaved };
};
const group = (name: string) => screen.getByRole('group', { name });
const pick = (scope: HTMLElement, label: string, value: string) => fireEvent.change(within(scope).getByLabelText(label), { target: { value } });

describe('BusinessRules', () => {
  beforeEach(() => { mdmMock.mockReset(); });

  it('lists rules with severity, enabled and priority', async () => {
    serve([rule(), rule({ id: 'b2', name: 'Segment format', enabled: false, priority: 20, definition: { ...rule().definition, severity: 'warning' } })]);
    const { container } = setup();
    expect(screen.getByRole('heading', { name: 'Business rules' })).toBeVisible();
    expect(await screen.findByText('Revenue needed')).toBeVisible();
    expect(screen.getByText('Error · Enabled · Priority 10')).toBeVisible();
    expect(screen.getByText('Warning · Disabled · Priority 20')).toBeVisible();
    expect(mdmMock).toHaveBeenCalledWith('listBusinessRules', { modelCode: 'crm', entityCode: 'Customer' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('builds a rule from dropdowns and sends exactly the rule definition', async () => {
    const save = vi.fn(() => ({ ok: true, value: rule() }));
    serve([], { saveBusinessRule: save });
    const { container, onSaved } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Add business rule' }));
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: ' Big customers ' } });
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'warning' } });
    fireEvent.change(screen.getByLabelText('Message (optional)'), { target: { value: 'Check big customers' } });

    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    pick(group('Condition 1'), 'Field', 'segment');
    pick(group('Condition 1'), 'Comparison', 'eq');
    pick(group('Condition 1'), 'Value from', 'value');
    pick(group('Condition 1'), 'Value', 'Enterprise');
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    pick(group('Condition 2'), 'Field', 'revenue');
    pick(group('Condition 2'), 'Comparison', 'gt');
    pick(group('Condition 2'), 'Value from', 'field');
    pick(group('Condition 2'), 'Other field', 'founded');
    fireEvent.change(screen.getByLabelText('Conditions must'), { target: { value: 'any' } });

    pick(group('Then action 1'), 'Action', 'derive');
    pick(group('Then action 1'), 'Field', 'name');
    pick(group('Then action 1'), 'Value', 'X-');
    fireEvent.click(within(group('Then action 1')).getByRole('button', { name: 'Add part' }));
    const part2 = within(group('Then action 1')).getByRole('group', { name: 'Part 2' });
    pick(part2, 'Value from', 'field');
    pick(part2, 'Other field', 'code');

    fireEvent.click(screen.getByRole('button', { name: 'Add else action' }));
    pick(group('Else action 1'), 'Action', 'length');
    pick(group('Else action 1'), 'Field', 'segment');
    pick(group('Else action 1'), 'Maximum length', '10');
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(save).toHaveBeenCalledWith({
      modelCode: 'crm', entityCode: 'Customer', name: 'Big customers', enabled: true, priority: 5,
      definition: {
        when: { any: [{ field: 'segment', op: 'eq', to: { value: 'Enterprise' } }, { field: 'revenue', op: 'gt', to: { field: 'founded' } }] },
        then: [{ kind: 'derive', field: 'name', parts: [{ value: 'X-' }, { field: 'code' }] }],
        else: [{ kind: 'length', field: 'segment', max: 10 }],
        severity: 'warning', message: 'Check big customers',
      },
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.queryByLabelText('Rule name')).toBeNull();
  });

  it('edits a rule in place, keeping its id, description and condition', async () => {
    const save = vi.fn(() => ({ ok: true, value: rule() }));
    serve([rule()], { saveBusinessRule: save });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Revenue needed' }));
    expect(screen.getByLabelText('Rule name')).toHaveValue('Revenue needed');
    expect(within(group('Condition 1')).getByLabelText('Value')).toHaveValue('Enterprise');
    fireEvent.click(screen.getByLabelText('Enabled'));
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(save).toHaveBeenCalledWith({
      modelCode: 'crm', entityCode: 'Customer', id: 'b1', name: 'Revenue needed', description: 'kept', enabled: false, priority: 10,
      definition: { when: { all: [{ field: 'segment', op: 'eq', to: { value: 'Enterprise' } }] }, then: [{ kind: 'required', field: 'revenue' }], else: [], severity: 'error' },
    });
  });

  it('switching from one rule to another shows the other rule', async () => {
    const save = vi.fn(() => ({ ok: true, value: rule() }));
    serve([rule(), rule({ id: 'b2', name: 'Segment format', priority: 20, definition: { ...rule().definition, then: [{ kind: 'pattern', field: 'segment', pattern: '^[A-Z]+$' }] } })],
      { saveBusinessRule: save });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Revenue needed' }));
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'Edited A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Segment format' }));
    expect(screen.getByLabelText('Rule name')).toHaveValue('Segment format');
    expect(screen.getByLabelText('Priority')).toHaveValue(20);
    expect(within(group('Then action 1')).getByLabelText('Pattern')).toHaveValue('^[A-Z]+$');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'b2', name: 'Segment format' }));
  });

  it('keeps a field that is no longer on the entity, and an empty priority becomes 100', async () => {
    const save = vi.fn(() => ({ ok: true, value: rule() }));
    serve([rule({ definition: { ...rule().definition, then: [{ kind: 'required', field: 'oldfield' }] } })], { saveBusinessRule: save });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Revenue needed' }));
    expect(within(group('Then action 1')).getByLabelText('Field')).toHaveValue('oldfield');
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ priority: 100, definition: expect.objectContaining({ then: [{ kind: 'required', field: 'oldfield' }] }) }));
  });

  it('keeps a condition the form cannot show as it is', async () => {
    const when = { not: { field: 'segment', op: 'blank' as const } };
    const save = vi.fn(() => ({ ok: true, value: rule() }));
    serve([rule({ definition: { ...rule().definition, when } })], { saveBusinessRule: save });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Revenue needed' }));
    expect(screen.getByText('This condition was set outside the Designer and is kept as it is.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ definition: expect.objectContaining({ when }) }));
  });

  it('shows field errors from save', async () => {
    serve([], { saveBusinessRule: () => ({ ok: false, errors: [
      { field: 'name', code: 'duplicate', message: 'A rule with this name already exists' },
      { field: 'segment', code: 'invalid', message: 'Patterns apply to text fields' },
      { field: null, code: 'invalid', message: 'A rule needs at least one action under "then"' },
    ] }) });
    const { container, onSaved } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Add business rule' }));
    fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText('Segment: Patterns apply to text fields')).toBeVisible();
    expect(screen.getByText('A rule needs at least one action under "then"')).toBeVisible();
    expect(screen.getByLabelText('Rule name')).toHaveAccessibleDescription('A rule with this name already exists');
    expect(onSaved).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('deletes a rule after confirming', async () => {
    const del = vi.fn(() => ({ ok: true, value: null }));
    serve([rule()], { deleteBusinessRule: del });
    const { onSaved } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule' }));
    expect(del).toHaveBeenCalledWith({ modelCode: 'crm', entityCode: 'Customer', id: 'b1' });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('validates all members batch by batch, showing progress', async () => {
    let release!: () => void;
    const validate = vi.fn((input: { after?: string }) => (input.after
      ? new Promise((r) => { release = () => r({ ok: true, value: { checked: 300, warnings: 2, errors: 1, nextCursor: null, startedAt: 'T0' } }); })
      : { ok: true, value: { checked: 500, warnings: 3, errors: 0, nextCursor: 'C500', startedAt: 'T0' } }));
    serve([rule()], { validateMembers: validate, queryMembers: () => ({ rows: [], nextCursor: null, total: 800 }) });
    const { onSaved } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Validate all' }));
    expect(await screen.findByText('Validated 500 of 800…')).toBeVisible();
    expect(validate).toHaveBeenNthCalledWith(1, { modelCode: 'crm', entityCode: 'Customer' });
    expect(validate).toHaveBeenNthCalledWith(2, { modelCode: 'crm', entityCode: 'Customer', after: 'C500', startedAt: 'T0' });
    release();
    expect(await screen.findByText('Validated 800 members: 5 with warnings, 1 breaking an error rule')).toBeVisible();
    expect(validate).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalled();
  });

  it('validates without a total when the count fails', async () => {
    serve([rule()], {
      validateMembers: () => ({ ok: true, value: { checked: 3, warnings: 0, errors: 0, nextCursor: null, startedAt: 'T0' } }),
      queryMembers: () => { throw new Error('offline'); },
    });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Validate all' }));
    expect(await screen.findByText('Validated 3 members: 0 with warnings, 0 breaking an error rule')).toBeVisible();
  });

  it('says when rules changed since the last validate all', async () => {
    serve([rule()]);
    const { rerender } = setup(customer({ rulesChangedAt: '2026-12-15T10:00:00Z', rulesValidatedAt: '2026-12-15T09:00:00Z' }));
    expect(await screen.findByText('Rules changed since the last validate all')).toBeVisible();
    rerender(<BusinessRules model={model()} entity={customer({ rulesChangedAt: '2026-12-15T10:00:00Z', rulesValidatedAt: '2026-12-15T11:00:00Z' })} onSaved={vi.fn()} />);
    expect(screen.queryByText('Rules changed since the last validate all')).toBeNull();
  });
});
