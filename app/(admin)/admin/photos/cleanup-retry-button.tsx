"use client";

import { Trash2 } from "lucide-react";
import { startTransition, useActionState } from "react";
import { unstable_rethrow } from "next/navigation";
import { useUnsavedChanges } from "./unsaved-changes";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { retryStorageCleanupAction, type AdminActionState } from "../actions";
import { useAdminConfirm } from "../confirm-provider";
import { ActionLabel } from "../action-label";

const initialState: AdminActionState = {};

export function CleanupRetryButton({ storagePath }: { storagePath: string }) {
  const confirm = useAdminConfirm();
  const [state, formAction, pending] = useActionState<AdminActionState, void>(
    async previous => {
      try { return await retryStorageCleanupAction(storagePath, previous); }
      catch (error) {
        unstable_rethrow(error);
        return { error: "File removal could not be confirmed. Refresh File maintenance before trying again." };
      }
    },
    initialState,
  );
  useUnsavedChanges(pending, pending);

  return (
    <div className="w-full shrink-0 sm:w-auto">
      <Button
        className="w-full sm:w-auto"
        aria-busy={pending}
        disabled={pending || Boolean(state.message)}
        type="button"
        onClick={async () => {
          if (pending || !await confirm({
            title: "Permanently remove unused file?",
            description: `Remove “${storagePath}” and any generated delivery source covered by its tracked cleanup? This cannot be undone. The database checks the reservation and provider again before removal.`,
            confirmLabel: "Permanently remove", destructive: true,
          })) return;
          startTransition(() => formAction());
        }}
      >
        <Trash2 aria-hidden="true" size={16} />
        <ActionLabel labels={["Remove unused file", "Removing file…"]} active={pending ? 1 : 0} />
      </Button>
      {state.error ? (
        <Alert variant="destructive" className="mt-2 max-w-64"><AlertDescription>{state.error}</AlertDescription></Alert>
      ) : null}
      {state.message ? (
        <p aria-live="polite" className="mt-2 max-w-64 wrap-anywhere text-sm leading-5">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
