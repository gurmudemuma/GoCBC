import { useCallback, useState } from 'react';

/**
 * Keeps one logical dialog channel active at a time.
 * Useful when one user action can touch multiple dialog states.
 */
export function useSingleDialogState<T extends string>(initial: T | null = null) {
  const [activeDialog, setActiveDialog] = useState<T | null>(initial);

  const openDialog = useCallback((dialog: T) => {
    setActiveDialog(dialog);
  }, []);

  const closeDialog = useCallback((dialog?: T) => {
    setActiveDialog((current) => {
      if (!dialog) return null;
      return current === dialog ? null : current;
    });
  }, []);

  const isDialogOpen = useCallback(
    (dialog: T) => activeDialog === dialog,
    [activeDialog]
  );

  return {
    activeDialog,
    openDialog,
    closeDialog,
    isDialogOpen,
    setActiveDialog,
  };
}

export default useSingleDialogState;
