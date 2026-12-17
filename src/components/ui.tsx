"use client";

import { useFormStatus } from "react-dom";
import { type ReactNode } from "react";

export function SubmitButton({
  children,
  className = "btn-primary",
  pendingText,
}: {
  children: ReactNode;
  className?: string;
  pendingText?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending}>
      {pending ? (pendingText ?? children) : children}
    </button>
  );
}

export function Alert({ kind = "info", children }: { kind?: "info" | "error" | "success" | "warn"; children: ReactNode }) {
  const styles = {
    info: "border-navy/20 bg-navy/5 text-navy-dark",
    error: "border-red-200 bg-red-50 text-red-800",
    success: "border-green-200 bg-green-50 text-green-800",
    warn: "border-gold/50 bg-gold/10 text-yellow-900",
  }[kind];
  return <div className={`rounded-lg border px-4 py-3 text-base ${styles}`}>{children}</div>;
}

export function ConfirmButton({
  children,
  message,
  className = "btn-danger",
  name,
  value,
}: {
  children: ReactNode;
  message: string;
  className?: string;
  /** Sent with the form when this button submits it, like any named submit button. */
  name?: string;
  value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      name={name}
      value={value}
      className={className}
      disabled={pending}
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
