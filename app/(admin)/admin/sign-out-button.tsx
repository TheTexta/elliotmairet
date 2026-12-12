"use client";

import { Button } from "@/components/ui/button";

import { signOutAction } from "./actions";
import { confirmAdminNavigation } from "./photos/unsaved-changes";

export function SignOutButton({ disabled = false, onAttempt }: { disabled?: boolean; onAttempt?: () => boolean }) {
  return (
    <form action={signOutAction} onSubmit={(event) => {
      if (disabled || (onAttempt && !onAttempt())) {
        event.preventDefault();
        return;
      }
      if (!confirmAdminNavigation("You have unsaved changes or an unfinished operation. Sign out?")) event.preventDefault();
    }}>
      <Button variant="link" className="cms-link" disabled={disabled} type="submit">
        <span>Sign out</span>
      </Button>
    </form>
  );
}
