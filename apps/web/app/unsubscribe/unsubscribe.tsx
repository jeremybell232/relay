"use client";
import { useState, useTransition } from "react";
import { setCommentEmails } from "./actions";

export function Unsubscribe({ u, t }: { u: string; t: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [pending, start] = useTransition();
  const set = (value: boolean) => start(async () => {
    if ((await setCommentEmails(u, t, value)).ok) setOn(value);
  });
  if (on === false)
    return (
      <>
        <h1>Comment emails are off</h1>
        <p>You won't get emails about new comments and replies. You'll still see them in relay.</p>
        <button className="unsub-link" disabled={pending} onClick={() => set(true)}>Turn them back on</button>
      </>
    );
  return (
    <>
      <h1>{on ? "Comment emails are on" : "Turn off comment emails?"}</h1>
      <p>{on ? "You'll get an email when someone comments on a file you made, or replies in a thread you're in." : "You'll stop getting emails about new comments and replies on relay files."}</p>
      {!on && <button className="unsub-btn" disabled={pending} onClick={() => set(false)}>Turn off</button>}
    </>
  );
}
