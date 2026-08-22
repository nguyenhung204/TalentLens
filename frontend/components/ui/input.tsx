import { forwardRef } from 'react';
import { cn } from '@/lib/cn';

/**
 * Thin typed wrapper around the existing `.field-control` token class
 * (globals.css) so new code gets a real component API without
 * re-implementing focus/hover/error styling that already exists.
 */
export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn('field-control', className)} {...props} />
  ),
);
Input.displayName = 'Input';

export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn('field-control', className)} {...props} />
  ),
);
Textarea.displayName = 'Textarea';

export const Select = forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => (
    <select ref={ref} className={cn('field-control', className)} {...props} />
  ),
);
Select.displayName = 'Select';

export interface FieldProps {
  label: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  /**
   * Explicit id for the error `<p>`. Pass this and wire the input's
   * `aria-describedby` to the same value so screen readers get a real
   * association instead of a dangling reference. Falls back to
   * `${htmlFor}-error` when omitted.
   */
  errorId?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}

/**
 * Label-above-input wrapper with helper/error text (Section 4.6 pattern):
 * label above, helper text optional, error text below, `gap-2` rhythm.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  errorId,
  required,
  children,
  className,
}: FieldProps) {
  const resolvedErrorId = errorId ?? (htmlFor ? `${htmlFor}-error` : undefined);
  return (
    <div className={cn('space-y-1.5', className)}>
      <label
        htmlFor={htmlFor}
        className="block text-[12px] font-medium uppercase tracking-wide text-muted"
      >
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-muted">{hint}</p>}
      {error && (
        <p id={resolvedErrorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
