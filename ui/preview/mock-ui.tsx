// DEV-ONLY mock of `@kirocrew/app-sdk/ui` for `npm run preview`. The real components come from the Kiro Crew host.
// Never imported by ui/src and never part of ui/dist/index.mjs.
import type { ButtonHTMLAttributes, FC, HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
const cx = (...parts: Array<string | undefined>): string => parts.filter((p) => p !== undefined && p !== "").join(" ");
export const PageHeader: FC<{ title: string; subtitle?: string }> = ({ title, subtitle }) => (
  <div className="kc-header">
    <h1>{title}</h1>
    {subtitle !== undefined && <p>{subtitle}</p>}
  </div>
);
export const Card: FC<HTMLAttributes<HTMLDivElement> & { children?: ReactNode }> = ({ className, children, ...rest }) => (
  <div {...rest} className={cx("kc-card", className)}>
    {children}
  </div>
);
export const CardTitle: FC<{ children?: ReactNode; className?: string }> = ({ children, className }) => <h3 className={cx("kc-card-title", className)}>{children}</h3>;
export const Btn: FC<ButtonHTMLAttributes<HTMLButtonElement> & { children?: ReactNode }> = ({ className, children, type, ...rest }) => (
  <button {...rest} type={type ?? "button"} className={cx("kc-btn", className)}>
    {children}
  </button>
);
export const Badge: FC<{ children?: ReactNode; className?: string; title?: string }> = ({ children, className, title }) => (
  <span className={cx("kc-badge", className)} {...(title !== undefined ? { title } : {})}>
    {children}
  </span>
);
export const StatCard: FC<{ label: string; value: ReactNode; accent?: boolean }> = ({ label, value, accent }) => (
  <div className={cx("kc-stat", accent === true ? "accent" : undefined)}>
    <div className="kc-stat-label">{label}</div>
    <div className="kc-stat-value">{value}</div>
  </div>
);
export const Input: FC<InputHTMLAttributes<HTMLInputElement>> = ({ className, ...rest }) => <input {...rest} className={cx("kc-input", className)} />;
export const EmptyState: FC<{ title?: string; description?: string; children?: ReactNode }> = ({ title, description, children }) => (
  <div className="kc-empty">
    {title !== undefined && <b>{title}</b>}
    {description !== undefined && <span>{description}</span>}
    {children}
  </div>
);
