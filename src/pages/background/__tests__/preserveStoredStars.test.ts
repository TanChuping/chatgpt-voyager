import { afterEach, expect, it, vi } from 'vitest';
import { StorageKeys } from '@/core/types/common';
vi.mock('webextension-polyfill', () => ({default:{notifications:undefined}}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
const key = StorageKeys.TIMELINE_STARRED_MESSAGES;
const url = 'https://chatgpt.com/c/A';
const record = {conversationId:'gpt:conv:A', conversationUrl:url, turnId:'one', content:'saved', starredAt:1};

async function harness(value: unknown, failRead = false) {
  let saved = value;
  const set = vi.fn(async (change) => { saved = structuredClone(change[key]); });
  const get = vi.fn(async () => {
    if (failRead) throw new Error('test_read_unavailable');
    return { [key]: structuredClone(saved) };
  });
  const listeners: any[] = [];
  const event = {addListener: vi.fn()};
  vi.stubGlobal('chrome', { storage:{local:{get,set},onChanged:event}, runtime:{
    id:'test', getManifest:()=>({}), onMessage:{addListener: (listener: unknown) => listeners.push(listener)},
  }, permissions:{onAdded:event,onRemoved:event} });
  await import('../index');
  const send = (type:string, payload:unknown) => new Promise<any>(resolve => listeners[0]({type,payload},{},resolve));
  return {send,set,value:()=>saved};
}

it.each([false,true])('rejects add without a write when the existing aggregate cannot be safely read (%s)', async (failRead) => {
  const opaque = { messages: { A: [record], old: { archived: true } } };
  const host = await harness(opaque,failRead);
  const result = await host.send('gv.starred.add',{...record,turnId:'two'});
  expect(result.ok).toBe(false);
  expect(host.set).not.toHaveBeenCalled();
  expect(host.value()).toEqual(opaque);
});

it('removes just the requested conversation and turn across legacy buckets', async () => {
  const other = { ...record, conversationUrl:'https://chatgpt.com/c/B' };
  const unrelated = {...record,turnId:'two'};
  const host = await harness({ messages:{old:[record,other,unrelated]} });
  const result = await host.send('gv.starred.remove',record);
  expect(result).toEqual({ok:true,removed:true});
  expect(host.value()).toEqual({messages:{old:[other,unrelated]}});
});
