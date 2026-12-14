import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestAttachment } from '@rayfin-app/shared';
import { mdm } from '@/lib/mdm';
import { Attachments } from './Attachments';

vi.mock('@/lib/mdm', () => ({ mdm: vi.fn() }));
const mdmMock = vi.mocked(mdm);
const file = (x: Partial<ChangeRequestAttachment> = {}): ChangeRequestAttachment => ({
  id: 'a1', fileName: 'quote.pdf', contentType: 'application/pdf', size: 2048, uploadedBy: 'ann@example.com', uploadedAt: '2026-01-02T03:04:05.000Z', ...x,
});

describe('Attachments', () => {
  beforeEach(() => mdmMock.mockReset());

  it('lists files and uploads a new one as base64', async () => {
    mdmMock.mockResolvedValue({ ok: true, value: file({ id: 'a2', fileName: 'hello.txt' }) });
    const onChanged = vi.fn();
    const { container } = render(<Attachments requestId="r1" files={[file()]} open me="bob@example.com" onChanged={onChanged} />);
    expect(screen.getByRole('button', { name: 'quote.pdf' })).toBeVisible();
    expect(screen.getByText(/2 KB/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Attach a file'), { target: { files: [new File(['hello'], 'hello.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('addChangeRequestAttachment', { id: 'r1', fileName: 'hello.txt', contentType: 'text/plain', content: 'aGVsbG8=' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('refuses a file over 2 MB without calling the server', async () => {
    render(<Attachments requestId="r1" files={[]} open me="bob@example.com" onChanged={vi.fn()} />);
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.bin');
    fireEvent.change(screen.getByLabelText('Attach a file'), { target: { files: [big] } });
    expect(await screen.findByText('At most 2 MB per file')).toBeVisible();
    expect(mdmMock).not.toHaveBeenCalled();
  });

  it('only the uploader may remove a file, and nothing changes on a closed request', () => {
    const { rerender } = render(<Attachments requestId="r1" files={[file(), file({ id: 'a2', fileName: 'mine.txt', uploadedBy: 'bob@example.com' })]} open me="bob@example.com" onChanged={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: /^Remove/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Remove mine.txt']);
    rerender(<Attachments requestId="r1" files={[file({ uploadedBy: 'bob@example.com' })]} open={false} me="bob@example.com" onChanged={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByLabelText('Attach a file')).toBeNull();
  });

  it('downloads a file', async () => {
    mdmMock.mockResolvedValue({ fileName: 'quote.pdf', contentType: 'application/pdf', content: 'JVBERi0x' });
    const url = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() });
    render(<Attachments requestId="r1" files={[file()]} open={false} me="bob@example.com" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'quote.pdf' }));
    await waitFor(() => expect(mdmMock).toHaveBeenCalledWith('getChangeRequestAttachment', { id: 'r1', attachmentId: 'a1' }));
    await waitFor(() => expect(url).toHaveBeenCalled());
  });
});
