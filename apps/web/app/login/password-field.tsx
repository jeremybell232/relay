"use client";
import { useRef, useState, type ReactNode, type Ref } from "react";

export const icon = (d: ReactNode, className?: string, strokeWidth = 1.7) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

// A password with a button to show it. `fresh`: choosing one, rather than typing yours.
export function PasswordField(props: { ref?: Ref<HTMLInputElement>; fresh: boolean; value: string; problem?: string; onChange: (value: string) => void; onBlur: () => void }) {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  return (
    <>
      <div className="input has-toggle" ref={box}>
        {icon(<><rect x="4.5" y="10.5" width="15" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>, "lead")}
        <input
          ref={props.ref} id="password" name="password" type={shown ? "text" : "password"} required
          autoComplete={props.fresh ? "new-password" : "current-password"} placeholder={props.fresh ? "At least 8 characters" : "Your password"}
          aria-describedby="password-error" aria-invalid={!!props.problem || undefined} value={props.value}
          onChange={(e) => props.onChange(e.target.value)} onBlur={props.onBlur}
        />
        <button type="button" className="reveal" aria-label={shown ? "Hide password" : "Show password"} aria-controls="password" onClick={() => { setShown(!shown); box.current?.querySelector("input")?.focus(); }}>
          {shown
            ? icon(<><path d="M3 3l18 18" /><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>)
            : icon(<><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>)}
        </button>
      </div>
      <p className="error" id="password-error" aria-live="polite">{props.problem}</p>
    </>
  );
}
