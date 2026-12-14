"use client";

import { ArrowRight } from "lucide-react";
import { useActionState, useLayoutEffect, useRef } from "react";
import { Action, Notice } from "@/lib/shared-cms/react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { loginAction, type AdminActionState } from "../actions";

const initialState: AdminActionState = {};

export function LoginForm() {
  const signingIn = useRef(false);
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  useLayoutEffect(() => {
    // Keep the server action directly bound; release before the next event
    // after the settled state commits.
    if (!pending) signingIn.current = false;
  }, [pending, state]);

  return (
    <form action={formAction} aria-label="Sign in to the archive" aria-busy={pending} className="mt-6 flex w-full flex-col gap-5"
      onSubmit={event => {
        if (signingIn.current || pending) { event.preventDefault(); return; }
        signingIn.current = true;
      }}>
      <fieldset disabled={pending} className="contents">
      <legend className="sr-only">Account details</legend>
      <Label className="flex flex-col gap-2">
        Email
        <Input
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          name="email"
          required
          type="email"
        />
      </Label>
      <Label className="flex flex-col gap-2">
        Password
        <Input
          autoComplete="current-password"
          name="password"
          required
          type="password"
        />
      </Label>
      {state.error ? (
        <Notice error>{state.error}</Notice>
      ) : null}
      <Action tone="primary"
        className="mt-2 justify-between"
        disabled={pending}
        aria-busy={pending}
        type="submit"
      >
        {pending ? "Signing in…" : "Sign in"}
        <ArrowRight aria-hidden="true" size={15} strokeWidth={1.8} />
      </Action>
      </fieldset>
    </form>
  );
}
