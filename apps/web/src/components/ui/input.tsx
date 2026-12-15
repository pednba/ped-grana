import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

/** 16 px para o celular não dar zoom ao focar. */
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'min-h-11 w-full rounded-xl border border-line bg-panel px-3 text-base text-fg outline-none focus:border-brand',
        className,
      )}
      {...props}
    />
  );
}
