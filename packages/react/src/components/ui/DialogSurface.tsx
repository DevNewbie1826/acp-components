import React, { useEffect, useRef } from 'react';
import styles from './dialog-surface.module.scss';

export interface DialogSurfaceProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  ariaLabel?: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  width?: 'sm' | 'md' | 'lg';
  className?: string;
  initialFocus?: boolean;
  onOverlayClick?: React.MouseEventHandler<HTMLDivElement>;
}

export function DialogSurface({
  title,
  description,
  ariaLabel,
  children,
  actions,
  width = 'md',
  className,
  initialFocus = true,
  onOverlayClick,
}: DialogSurfaceProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialFocus) {
      dialogRef.current?.focus();
    }
  }, [initialFocus]);

  const widthClass = styles[`acpDialogSurfaceSize${width[0].toUpperCase()}${width.slice(1)}`];

  return (
    <div
      className={styles.acpDialogSurfaceOverlay}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={onOverlayClick}
    >
      <div
        className={[styles.acpDialogSurface, widthClass, className ?? ''].filter(Boolean).join(' ')}
        ref={dialogRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.acpDialogSurfaceHeader}>
          <h3 className={styles.acpDialogSurfaceTitle}>{title}</h3>
          {description && <p className={styles.acpDialogSurfaceDescription}>{description}</p>}
        </div>
        {children && <div className={styles.acpDialogSurfaceBody}>{children}</div>}
        {actions && <div className={styles.acpDialogSurfaceActions}>{actions}</div>}
      </div>
    </div>
  );
}
