import { useState } from 'react';
import { Button } from './button';

/** Ação destrutiva em dois toques: o primeiro só pede confirmação. */
export function ConfirmButton({
  label,
  confirm,
  onConfirm,
  disabled,
}: {
  label: string;
  confirm: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      disabled={disabled}
      className={armed ? 'border-desp text-desp' : 'text-desp'}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      onBlur={() => setArmed(false)}
    >
      {armed ? confirm : label}
    </Button>
  );
}
