"use client";

/** Header checkbox that checks or clears every checkbox with the given name in the same form. */
export function CheckAll({ name }: { name: string }) {
  return (
    <input
      type="checkbox"
      className="h-5 w-5"
      aria-label="Select all"
      onChange={(e) => {
        e.currentTarget.form?.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`).forEach((b) => (b.checked = e.currentTarget.checked));
      }}
    />
  );
}
