import { createHash } from 'node:crypto';

// Unversioned writes need distinct keys for different changes to the same row.
// Only an opaque digest is used for deduplication. Never send patch contents.
export function editKey(kind: 'pool' | 'room' | 'event', id: string, patch: Record<string, unknown>) {
  const digest = createHash('sha256').update(JSON.stringify(patch, Object.keys(patch).sort())).digest('hex');
  return [kind, id, 'edit', digest].join(':');
}
