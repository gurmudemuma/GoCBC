import React, { useCallback, useState } from 'react';
import { Button, ButtonProps } from 'antd';
import PendingClockIcon from '@/components/common/PendingClockIcon';

type PendingClockAntButtonProps = Omit<ButtonProps, 'onClick'> & {
  onClick?: ButtonProps['onClick'];
};

const PendingClockAntButton: React.FC<PendingClockAntButtonProps> = ({
  onClick,
  loading: externalLoading,
  disabled,
  icon,
  ...props
}) => {
  const [pending, setPending] = useState(false);

  const handleClick = useCallback((event: Parameters<NonNullable<ButtonProps['onClick']>>[0]) => {
    const result = onClick?.(event);
    if (!result || typeof (result as Promise<unknown>).then !== 'function') return;

    setPending(true);
    return Promise.resolve(result).finally(() => setPending(false));
  }, [onClick]);

  const isPending = pending || Boolean(externalLoading);

  return (
    <Button
      {...props}
      onClick={handleClick}
      loading={false}
      disabled={disabled || Boolean(externalLoading)}
      icon={isPending ? <PendingClockIcon /> : icon}
      aria-busy={isPending || undefined}
    />
  );
};

export default PendingClockAntButton;
export { PendingClockAntButton };
