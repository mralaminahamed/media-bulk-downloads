import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ErrorState } from '@/extension/popup/components/states/ErrorState';

const reloadActiveTab = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/extension/shared/active-tab/collect-active-tab', () => ({ reloadActiveTab }));

describe('ErrorState', () => {
  it('asks for site access, and rescans only once it is granted', async () => {
    const onRetry = vi.fn();
    const request = vi.mocked(chrome.permissions.request as (p: unknown) => Promise<boolean>);
    render(<ErrorState message="nope" fix="allow" onRetry={onRetry} />);
    request.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /allow access/i }));
    await new Promise((r) => setTimeout(r, 0));
    expect(request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });
    expect(onRetry).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /allow access/i }));
    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
  });

  it('reloads the tab, then rescans', async () => {
    const onRetry = vi.fn();
    render(<ErrorState message="nope" fix="reload" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: /reload this tab/i }));
    expect(screen.getByRole('button', { name: /reloading/i })).toBeDisabled();
    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    expect(reloadActiveTab).toHaveBeenCalled();
  });

  it('strips the "Can\'t read this page:" prefix and shows the remaining message', () => {
    render(<ErrorState message="Can't read this page: boom happened" onRetry={vi.fn()} />);
    expect(screen.getByText('boom happened')).toBeInTheDocument();
    expect(screen.getByText('Can\'t read this page')).toBeInTheDocument();
  });

  it('falls back to the default restricted-pages body when the message is empty', () => {
    render(<ErrorState message="" onRetry={vi.fn()} />);
    expect(screen.getByText(/restricted and can't be scanned/i)).toBeInTheDocument();
  });

  it('calls onRetry when the Try again button is clicked', () => {
    const onRetry = vi.fn();
    render(<ErrorState message="nope" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
