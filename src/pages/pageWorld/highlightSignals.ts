const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

// Only the parent chain ending at the selected answer belongs to this branch.
export function branchSignal(
  source: string,
  boundary: string,
  conversation: {
    conversation_id?: string;
    current_node?: string;
    mapping?: Record<
      string,
      { parent: string | null; message?: { id?: string; author?: { role?: string } } }
    >;
  },
) {
  const target = conversation?.conversation_id;
  if (
    !uuid.test(source) ||
    !target ||
    !uuid.test(target) ||
    target === source ||
    !uuid.test(boundary) ||
    conversation.current_node !== boundary
  )
    return;
  const ids: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = boundary;
  while (cursor !== null) {
    if (!cursor || seen.has(cursor) || seen.size >= 50000) return;
    seen.add(cursor);
    const node: NonNullable<typeof conversation.mapping>[string] | undefined =
      conversation.mapping?.[cursor];
    if (!node) return;
    if (node.message?.id && ['user', 'assistant'].includes(node.message.author?.role ?? ''))
      ids.push(node.message.id);
    cursor = node.parent;
  }
  if (ids.includes(boundary)) return { source, target, boundary, ids };
}

export function observeHighlightAction(input: RequestInfo | URL, init?: RequestInit) {
  const request = typeof input === 'object' && 'method' in input ? input : undefined;
  const method = (init?.method ?? request?.method)?.toUpperCase();
  if (!method || !['POST', 'PATCH', 'DELETE'].includes(method)) return;
  const url = new URL(request?.url ?? String(input), location.href);
  if (url.origin !== location.origin) return;
  const branch = method === 'POST' && url.pathname === '/backend-api/conversation/new_branch';
  const id = /^\/backend-api\/conversation\/(?:id\/)?([^/]+)$/.exec(url.pathname)?.[1];
  if (!branch && (!id || !uuid.test(id) || method === 'POST')) return;
  const body =
    method === 'DELETE'
      ? Promise.resolve(null)
      : typeof init?.body === 'string'
        ? Promise.resolve(JSON.parse(init.body))
        : request && !init?.body
          ? request
              .clone()
              .json()
              .catch(() => null)
          : Promise.resolve(null);
  return async (response: Response) => {
    if (!response.ok || response.redirected || response.status === 202) return;
    const data = response.status === 204 ? null : await response.clone().json();
    if (data?.error || data?.success === false) return;
    const args = await body;
    if (branch) {
      const signal = branchSignal(args?.conversation_id, args?.message_id, data?.conversation);
      if (signal)
        window.postMessage({ __gvType: 'gv-highlight-branch', ...signal }, location.origin);
    } else if (method === 'DELETE' || args?.is_visible === false) {
      // Device-local hint only. Never mutate the user's records or backup.
      if (localStorage.getItem('gptTextHighlights:' + id)) {
        localStorage.setItem('gv:highlight-deleted:' + id, '1');
        window.postMessage({ __gvType: 'gv-highlight-deleted', id }, location.origin);
      }
    }
  };
}
