import { act, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DuplicateMatch, DuplicateRuleDto, MemberValue } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { DuplicateNotice } from './DuplicateNotice';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);

const rules: DuplicateRuleDto[] = [{ id: 'r1', name: 'Same company', fields: [{ field: 'name', method: 'fuzzy', threshold: 0.85 }, { field: 'segment', method: 'exact' }] }];
const match = (code: string, score = 1): DuplicateMatch => ({ code, name: `Name ${code}`, status: 'active', score, rules: ['Same company'] });
const notice = (name: string, values: Record<string, MemberValue>, code?: string) =>
  <DuplicateNotice modelCode="crm" entityCode="Customer" code={code} name={name} values={values} rules={rules} />;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('DuplicateNotice', () => {
  beforeEach(() => { mdmMock.mockReset(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  it('checks 500 ms after the last change and links the first five matches', async () => {
    mdmMock.mockResolvedValue({ matches: [match('C7', 0.923), ...['C2', 'C3', 'C4', 'C5', 'C6', 'C8'].map((c) => match(c))], truncated: true });
    const { container, rerender } = render(notice('Acme', { segment: 'SMB', revenue: '1' }));
    await wait(300);
    rerender(notice('Acme GmbH', { segment: 'SMB', revenue: '1' }));
    await wait(499);
    expect(mdmMock).not.toHaveBeenCalled();
    await wait(1);
    expect(mdmMock).toHaveBeenCalledTimes(1);
    expect(mdmMock).toHaveBeenCalledWith('findDuplicates', { modelCode: 'crm', entityCode: 'Customer', name: 'Acme GmbH', values: { segment: 'SMB', revenue: '1' } });
    expect(screen.getByText('Possible duplicates')).toBeVisible();
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['C7 · Name C7 · 92%', 'C2 · Name C2 · 100%', 'C3 · Name C3 · 100%', 'C4 · Name C4 · 100%', 'C5 · Name C5 · 100%']);
    expect(links[0]).toHaveAttribute('href', '#/m/crm/e/Customer/c/C7');
    expect(screen.getByText('and 2 more')).toBeVisible();
    expect(screen.getByText('Only the first 50,000 members were checked.')).toBeVisible();
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('does not check again when a field outside the rules changes', async () => {
    mdmMock.mockResolvedValue({ matches: [], truncated: false });
    const { rerender } = render(notice('Acme', { segment: 'SMB', revenue: '1' }));
    await wait(500);
    rerender(notice('Acme', { segment: 'SMB', revenue: '2' }));
    await wait(1000);
    expect(mdmMock).toHaveBeenCalledTimes(1);
  });

  it('passes the code of the member being edited', async () => {
    mdmMock.mockResolvedValue({ matches: [], truncated: false });
    render(notice('Acme', { segment: null }, 'C1'));
    await wait(500);
    expect(mdmMock).toHaveBeenCalledWith('findDuplicates', expect.objectContaining({ code: 'C1' }));
  });

  it('stays empty when the check fails', async () => {
    mdmMock.mockRejectedValue(new Error('boom'));
    const { container } = render(notice('Acme', { segment: 'SMB' }));
    await wait(500);
    expect(mdmMock).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('skips the check while every rule field is blank', async () => {
    const { container } = render(notice('  ', { segment: '', revenue: '5' }));
    await wait(2000);
    expect(mdmMock).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });
});
