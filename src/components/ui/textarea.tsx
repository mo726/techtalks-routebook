import { useId, type ReactNode, type TextareaHTMLAttributes } from "react";

type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
};

/** Multi-line text field that matches the shared Input styling and labelling. */
export function Textarea({
  "aria-describedby": describedBy,
  className = "",
  error,
  hint,
  id,
  label,
  rows = 4,
  ...props
}: TextareaProps) {
  const generatedId = useId();
  const textareaId = id ?? generatedId;
  const hintId = hint ? `${textareaId}-hint` : undefined;
  const errorId = error ? `${textareaId}-error` : undefined;
  const descriptionIds = [describedBy, hintId, errorId].filter(Boolean).join(" ");

  return (
    <div className="space-y-1.5">
      <label className="block text-sm font-medium text-slate-800" htmlFor={textareaId}>
        {label}
      </label>
      <textarea
        {...props}
        aria-describedby={descriptionIds || undefined}
        aria-invalid={error ? true : props["aria-invalid"]}
        className={`w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100 ${error ? "border-red-500 focus:border-red-600 focus:ring-red-100" : ""} ${className}`}
        id={textareaId}
        rows={rows}
      />
      {hint ? (
        <div className="text-sm text-slate-500" id={hintId}>
          {hint}
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-red-700" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
