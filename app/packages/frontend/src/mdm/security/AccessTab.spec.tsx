import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mdm } from '@/lib/mdm';
import { AccessTab } from './AccessTab';
import { customer, grant, securityCatalog } from './testing';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const rows = [
  grant({ id: 'own', scopes: ['DE', null, null] }),
  grant({ id: 'inh', userEmail: 'bob@example.com', role: 'readonly', entityCode: null, inherited: true }),
];

function serve(revoke: unknown = { ok: true, value: null }) {
  mdmMock.mockImplementation((async (name: string) => (name === 'listAccess' ? rows : revoke)) as never);
}
const renderTab = () => {
  const c = securityCatalog();
  return render(<AccessTab model={c.models[0]} entity={customer(c)} global />);
};

describe('AccessTab', () => {
  beforeEach(() => mdmMock.mockReset());

  it('lists own and inherited access; inherited rows link to their source and cannot be changed', async () => {
    serve();
    const { container } = renderTab();
    const own = (await screen.findByText('ann@example.com')).closest('tr')!;
    expect(own).toHaveTextContent('region = DE');
    expect(within(own).getByRole('button', { name: 'Remove' })).toBeVisible();
    const inherited = screen.getByText('bob@example.com').closest('tr')!;
    expect(inherited).toHaveTextContent('Inherited');
    expect(within(inherited).getByRole('link', { name: /CRM \(whole model\)/ })).toHaveAttribute('href', '#/security/m/crm');
    expect(within(inherited).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(inherited).queryByRole('button', { name: /edit/i })).toBeNull();
    expect(mdmMock).toHaveBeenCalledWith('listAccess', { modelCode: 'crm', entityCode: 'Customer' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names an inherited source it cannot administer without linking to it', async () => {
    const both = [grant({ id: 'm', userEmail: 'bob@example.com', entityCode: null, inherited: true }),
      grant({ id: 'g', userEmail: 'cy@example.com', modelCode: null, entityCode: null, inherited: true })];
    mdmMock.mockImplementation((async () => both) as never);
    const c = securityCatalog();
    const { rerender } = render(<AccessTab model={{ ...c.models[0], canAdmin: false }} entity={customer(c)} global={false} />);
    expect(await screen.findByText('CRM (whole model)')).toBeInTheDocument();
    expect(screen.getByText('(all models)')).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    rerender(<AccessTab model={c.models[0]} entity={customer(c)} global />);
    expect(screen.getByRole('link', { name: '(all models)' })).toHaveAttribute('href', '#/security');
    expect(screen.getByRole('link', { name: 'CRM (whole model)' })).toBeInTheDocument();
  });

  it('asks before removing, and shows a refusal inline', async () => {
    serve({ ok: false, errors: [{ field: null, code: 'lastAdmin', message: 'The app needs at least one global administrator.' }] });
    renderTab();
    const own = (await screen.findByText('ann@example.com')).closest('tr')!;
    fireEvent.click(within(own).getByRole('button', { name: 'Remove' }));
    expect(within(own).getByRole('group', { name: 'Remove access?' })).toBeVisible();
    fireEvent.click(within(own).getByRole('button', { name: 'Remove' }));
    expect(mdmMock).toHaveBeenCalledWith('revokeAccess', { id: 'own' });
    expect(await screen.findByRole('alert')).toHaveTextContent('The app needs at least one global administrator.');
  });

  it('removes and reloads', async () => {
    serve();
    renderTab();
    const own = (await screen.findByText('ann@example.com')).closest('tr')!;
    fireEvent.click(within(own).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(own).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mdmMock.mock.calls.filter(([n]) => n === 'listAccess')).toHaveLength(2));
  });
});
