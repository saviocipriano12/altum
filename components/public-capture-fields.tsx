"use client";

import { ShieldCheck } from "lucide-react";
import type { CaptureFieldDefinition } from "@/lib/capture-form";

export function ReturnToSite({ referrer }: { referrer: string }) {
  if (!referrer || typeof window === "undefined") return null;
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin === window.location.origin) return null;
  return <a href={url.origin} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline">Voltar ao site</a>;
}

export function DynamicField({
  field,
  value,
  onChange,
}: {
  field: CaptureFieldDefinition;
  value: string | number | boolean | undefined;
  onChange: (value: string | number | boolean) => void;
}) {
  const commonLabel = (
    <span className="text-xs uppercase tracking-[0.14em] text-white/55">
      {field.label}
      {field.required ? " *" : ""}
    </span>
  );

  if (field.type === "textarea") {
    return (
      <label className="block space-y-1">
        {commonLabel}
        <textarea
          data-capture-field={field.id}
          required={field.required}
          value={String(value ?? "")}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.placeholder}
          className="min-h-[120px] w-full rounded-2xl border border-white/20 bg-black/30 px-3 py-3 text-base text-white placeholder:text-white/45 focus-visible:outline-2 focus-visible:outline-blue-300 sm:text-sm"
        />
        {field.helperText ? <p className="text-xs text-white/42">{field.helperText}</p> : null}
      </label>
    );
  }

  if (field.type === "select") {
    return (
      <label className="block space-y-1">
        {commonLabel}
        <select
          data-capture-field={field.id}
          required={field.required}
          value={String(value ?? "")}
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-2xl border border-white/20 bg-black/30 px-3 py-3 text-base text-white focus-visible:outline-2 focus-visible:outline-blue-300 sm:text-sm"
        >
          <option value="">Selecione</option>
          {(field.options || []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        {field.helperText ? <p className="text-xs text-white/42">{field.helperText}</p> : null}
      </label>
    );
  }

  if (field.type === "checkbox") {
    return (
      <button
        type="button"
        data-capture-field={field.id}
        aria-pressed={value === true}
        onClick={() => onChange(!(value === true))}
        className={`w-full rounded-2xl border p-4 text-left transition focus-visible:outline-2 focus-visible:outline-blue-300 ${
          value === true ? "border-blue-300/30 bg-blue-400/[0.08]" : "border-white/10 bg-white/[0.03]"
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-white">{field.label}</p>
            {field.helperText ? <p className="mt-2 text-xs leading-5 text-white/56">{field.helperText}</p> : null}
          </div>
          <ShieldCheck className={`h-4 w-4 ${value === true ? "text-emerald-200" : "text-white/30"}`} />
        </div>
      </button>
    );
  }

  return (
    <CaptureField
      label={field.label}
      fieldKey={field.id}
      value={String(value ?? "")}
      onChange={(nextValue) => onChange(field.type === "number" && nextValue ? Number(nextValue) : nextValue)}
      placeholder={field.placeholder}
      type={field.type === "date" ? "date" : field.type === "number" ? "number" : "text"}
      required={field.required}
    />
  );
}

export function CaptureField(props: {
  label: string;
  fieldKey?: string;
  autoComplete?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  type?: string;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs uppercase tracking-[0.14em] text-white/55">{props.label}</span>
      <input
        type={props.type || "text"}
        data-capture-field={props.fieldKey}
        autoComplete={props.autoComplete}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        required={props.required}
        className="w-full rounded-2xl border border-white/20 bg-black/30 px-3 py-3 text-base text-white placeholder:text-white/45 focus-visible:outline-2 focus-visible:outline-blue-300 sm:text-sm"
      />
    </label>
  );
}
