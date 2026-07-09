import React from 'react';
import styles from './action-button.module.scss';

export type ActionButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ActionButtonSize = 'sm' | 'md' | 'touch';

export interface ActionButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionButtonVariant;
  size?: ActionButtonSize;
  loading?: boolean;
}

export const ActionButton = React.forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    disabled,
    className,
    children,
    ...props
  },
  ref,
) {
  const classes = [
    styles.acpActionButton,
    styles[`acpActionButtonVariant${variant[0].toUpperCase()}${variant.slice(1)}`],
    styles[`acpActionButtonSize${size[0].toUpperCase()}${size.slice(1)}`],
    loading ? styles.acpActionButtonLoading : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  return (
    <button
      ref={ref}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <span className={styles.acpActionButtonSpinner} aria-hidden />}
      <span className={styles.acpActionButtonLabel}>{children}</span>
    </button>
  );
});
