import React, { useCallback, useState } from 'react';
import { Button, ButtonProps } from '@mui/material';
import PendingClockIcon from '@/components/common/PendingClockIcon';

type PendingClockButtonProps = Omit<ButtonProps, 'onClick'> & {
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => unknown;
};

const PendingClockButton = React.forwardRef<HTMLButtonElement, PendingClockButtonProps>(
  ({ onClick, startIcon, ...props }, ref) => {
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
      <Button
        {...props}
        ref={ref}
        onClick={handleClick}
        aria-busy={pending || props['aria-busy'] || undefined}
        startIcon={pending ? <PendingClockIcon /> : startIcon}
      />
    );
  },
);

PendingClockButton.displayName = 'PendingClockButton';

export default PendingClockButton;
export { PendingClockButton };
