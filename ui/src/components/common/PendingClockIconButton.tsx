import React, { useCallback, useState } from 'react';
import { IconButton, IconButtonProps } from '@mui/material';
import PendingClockIcon from '@/components/common/PendingClockIcon';

type PendingClockIconButtonProps = Omit<IconButtonProps, 'onClick'> & {
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => unknown;
};

const PendingClockIconButton = React.forwardRef<HTMLButtonElement, PendingClockIconButtonProps>(
  ({ onClick, children, ...props }, ref) => {
    const [pending, setPending] = useState(false);

    const handleClick = useCallback(async (event: React.MouseEvent<HTMLButtonElement>) => {
      const result = onClick?.(event);
      if (!result || typeof (result as Promise<unknown>).then !== 'function') return;

      setPending(true);
      try {
        await result;
      } finally {
        setPending(false);
      }
    }, [onClick]);

    return (
      <IconButton
        {...props}
        ref={ref}
        onClick={handleClick}
        aria-busy={pending || props['aria-busy'] || undefined}
      >
        {pending ? <PendingClockIcon /> : children}
      </IconButton>
    );
  },
);

PendingClockIconButton.displayName = 'PendingClockIconButton';

export default PendingClockIconButton;
export { PendingClockIconButton };
