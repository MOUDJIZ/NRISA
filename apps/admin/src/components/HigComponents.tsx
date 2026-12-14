import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary';
  children: ReactNode;
}

export function HigButton({ variant = 'primary', children, className = '', ...props }: ButtonProps) {
  const variantClass = variant === 'primary' ? 'nrisa-btn-primary' : 'nrisa-btn-secondary';
  return (
    <button className={`nrisa-btn ${variantClass} ${className}`.trim()} {...props}>
      {children}
    </button>
  );
}

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

export function HigTextField({ label, id, className = '', ...props }: TextFieldProps) {
  const inputId =
    id ||
    `field-${label
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={inputId} style={{ fontSize: 13, fontWeight: 600 }}>
        {label}
      </label>
      <input id={inputId} className={`nrisa-input ${className}`.trim()} {...props} />
    </div>
  );
}

export function GroupedList({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section>
      {title && (
        <h2
          style={{
            margin: '0 0 8px 4px',
            fontSize: 13,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            color: 'var(--nrisa-text-secondary)',
          }}
        >
          {title}
        </h2>
      )}
      <div className="nrisa-card-group">{children}</div>
    </section>
  );
}

export function GroupedRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="nrisa-row">
      <span style={{ fontWeight: 500 }}>{label}</span>
      <span style={{ color: 'var(--nrisa-text-secondary)' }}>{value}</span>
    </div>
  );
}

export function StateView({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="nrisa-card-group"
      role="status"
      aria-live="polite"
      style={{ padding: 28, textAlign: 'center', display: 'grid', gap: 10, justifyItems: 'center' }}
    >
      <strong style={{ fontSize: 17 }}>{title}</strong>
      <p style={{ margin: 0, color: 'var(--nrisa-text-secondary)', maxWidth: 420 }}>
        {description}
      </p>
      {action}
    </div>
  );
}
