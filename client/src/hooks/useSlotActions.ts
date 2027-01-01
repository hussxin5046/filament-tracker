import { useCallback } from 'react';
import { useConfirm } from '@/components/ui/Modal';
import { useAction } from '@/components/ui/Toast';
import { useWorkspace } from '@/context/WorkspaceContext';
import { useItems } from '@/hooks/useCatalog';
import { api } from '@/lib/api';
import { isStickerTag } from '@/lib/spoolMatch';
import type { Slot, SubUnit } from '@/lib/types';

/** Loading and unloading a slot, from wherever it is done: the machines page, an item's sheet, a scan. */
export function useSlotActions() {
  const { wsPath } = useWorkspace();
  const { items } = useItems();
  const { run, busy } = useAction();
  const confirm = useConfirm();
  /** Put an item in a slot (it leaves wherever it was), or empty the slot with null. Resolves true when done. */
  const setSlot = useCallback(
    async (subUnit: Pick<SubUnit, 'id'>, slot: Pick<Slot, 'position' | 'itemId' | 'detected'>, itemId: string | null) => {
      const before = slot.itemId && slot.itemId !== itemId ? items.find((item) => item.id === slot.itemId)?.name : undefined;
      const item = items.find((candidate) => candidate.id === itemId);
      // The printer reads this spool's own tag. The item learns it, unless that takes a tag from something.
      const tagId = itemId && slot.detected?.state === 'loaded' ? slot.detected.tagId : null;
      const owner = tagId ? items.find((other) => other.tagId === tagId && other.id !== itemId) : undefined;
      const own = tagId && item?.tagId && item.tagId !== tagId ? item.tagId : null;
      const moveTag =
        Boolean(owner || own) &&
        (await confirm({
          title: 'Use this spool\'s tag too?',
          message: [
            owner ? `The tag the printer reads on this spool belongs to ${owner.name}.` : '',
            own ? `${item!.name} already has ${isStickerTag(own) ? 'an NFC sticker, which would stop working' : 'another tag, which would be forgotten'}.` : '',
            'Move the tag if the printer should know this spool by itself from now on.',
          ].filter(Boolean).join(' '),
          confirmLabel: 'Load and move the tag',
          cancelLabel: 'Load only',
        }));
      const out = before ? `${before} is on the move until you put it away.` : '';
      return run(
        () => api.put(wsPath(`/sub-units/${subUnit.id}/slots/${slot.position}`)!, { itemId, ...(moveTag ? { moveTag } : {}) }),
        [itemId ? 'Loaded.' : 'Unloaded.', out].filter(Boolean).join(' '),
      );
    },
    [run, wsPath, items, confirm],
  );
  return { setSlot, busy };
}
