import { useSyncExternalStore } from 'react';
import { api, ApiError } from '@/lib/api';
import { refreshAll } from '@/lib/store';

/**
 * Sending a sliced file to the printer control program, a piece at a time. It lives outside the screens, so moving
 * around the app does not stop it; closing the page does. One file at a time.
 */

/** As FILE_PIECE_BYTES and FILE_MAX_BYTES in protocol/src/control.ts. */
const PIECE = 1024 * 1024;
export const MAX_FILE = 500 * 1024 * 1024;
const WAIT_MS = 3000;
/** About a minute without getting anywhere: a phone changing network, or Wrkbench restarting. */
const TRIES = 20;

export interface SlicedUpload {
  name: string;
  bytes: number;
  sent: number;
  state: 'sending' | 'waiting' | 'done' | 'failed';
  /** What went wrong, or the name it was kept under. */
  message: string;
}

let current: SlicedUpload | null = null;
const listeners = new Set<() => void>();
const show = (next: SlicedUpload | null) => {
  current = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useSlicedUpload = () => useSyncExternalStore(subscribe, () => current);

const keepOpen = (event: BeforeUnloadEvent) => event.preventDefault();
/** No answer, a program that is away for a moment or a server in trouble: worth another try. Anything else is a no. */
const passing = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.status === 409 || error.status >= 500);

/** `base` is the workspace's own address, kept for the whole upload even if another workspace is opened meanwhile. */
export async function sendSlicedFile(base: string, file: File): Promise<void> {
  if (current?.state === 'sending' || current?.state === 'waiting') return;
  let upload: SlicedUpload = { name: file.name, bytes: file.size, sent: 0, state: 'sending', message: '' };
  const update = (change: Partial<SlicedUpload>) => show((upload = { ...upload, ...change }));
  const insist = async <T>(ask: () => Promise<T>): Promise<T> => {
    for (let tries = 1; ; tries += 1) {
      try {
        const answer = await ask();
        if (upload.state === 'waiting') update({ state: 'sending' });
        return answer;
      } catch (error) {
        if (!passing(error) || tries === TRIES) throw error;
        update({ state: 'waiting' });
        await new Promise((resolve) => window.setTimeout(resolve, WAIT_MS));
      }
    }
  };
  update({});
  window.addEventListener('beforeunload', keepOpen);
  try {
    const { id } = await insist(() => api.put<{ id: string }>(`${base}/printer-control/uploads`, { name: file.name, bytes: file.size }));
    while (upload.sent < file.size) {
      const from = upload.sent;
      const { offset } = await insist(() => api.piece<{ offset: number }>(`${base}/printer-control/uploads/${id}?offset=${from}`, file.slice(from, from + PIECE, 'application/octet-stream')));
      update({ sent: offset });
    }
    const { name } = await insist(() => api.put<{ name: string }>(`${base}/printer-control/files/${id}`, {}));
    update({ state: 'done', message: name });
    void refreshAll();
  } catch (error) {
    update({ state: 'failed', message: (error as Error).message });
  } finally {
    window.removeEventListener('beforeunload', keepOpen);
  }
}
