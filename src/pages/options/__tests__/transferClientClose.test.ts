import { afterEach, expect, it, vi } from 'vitest';

import { connectTransfer } from '../transferClient';

afterEach(() => vi.unstubAllGlobals());

it('settles every pending request on a local close without reporting a remote loss', async () => {
  const postMessage = vi.fn();
  const disconnect = vi.fn();
  // Chrome sends the disconnect event to the other endpoint only on explicit close.
  vi.stubGlobal('chrome', {
    runtime: { id: 'extension' },
    tabs: { connect: () => ({
      postMessage, disconnect,
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    }) },
  });
  const lost = vi.fn();
  const client = connectTransfer(1, lost);
  const errors: string[] = [];
  void client.request('cloud-export').catch((e: Error) => errors.push(e.message));
  void client.request('folders-ready').catch((e: Error) => errors.push(e.message));
  client.close();
  client.close();
  await Promise.resolve();
  expect(errors).toEqual(['connection', 'connection']);
  await expect(client.request('ping')).rejects.toThrow('connection');
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(lost).not.toHaveBeenCalled();
});
