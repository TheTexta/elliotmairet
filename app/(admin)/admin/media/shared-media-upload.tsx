"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Asset, createMediaClient } from "@/lib/dextery-media/dextery-media";
import { Action, Field } from "@/lib/shared-cms/react";
import { useAdminUploadNavigation } from "../admin-workspace";

type UploadTarget = Pick<Asset, "id" | "filename">;

export function SharedMediaUpload({ client, resume, onBusyChange, onUpdate }: {
  client: ReturnType<typeof createMediaClient>;
  resume: UploadTarget | null;
  onBusyChange: (busy: boolean) => void;
  onUpdate: () => void;
}) {
  const { setUploadBusy } = useAdminUploadNavigation();
  const controller = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState(resume);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const uploading = progress !== null;

  useEffect(() => {
    if (resume) fileInput.current?.focus();
  }, [resume]);

  useEffect(() => {
    if (!uploading) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  useEffect(() => () => {
    if (!controller.current) return;
    controller.current.abort();
    controller.current = null;
    setUploadBusy(false);
    onBusyChange(false);
  }, [onBusyChange, setUploadBusy]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || controller.current) return;
    const form = event.currentTarget;
    const transfer = new AbortController();
    controller.current = transfer;
    setUploadBusy(true);
    onBusyChange(true);
    setProgress(0);
    setMessage("");
    setError("");
    let uploadKnown = Boolean(target);

    try {
      const result = await client.upload(file, {
        resumeId: target?.id,
        signal: transfer.signal,
        onProgress: value => { if (controller.current === transfer) setProgress(value); },
        onCreated: asset => {
          uploadKnown = true;
          if (controller.current === transfer) setTarget(asset);
        },
      });
      if (controller.current !== transfer) return;
      if (result.status === "uploading") {
        throw new Error("Upload completion could not be confirmed. Resume to check and finish it.");
      }
      if (result.status === "failed") {
        throw new Error(result.error || "Processing failed. Review the upload in the library.");
      }
      setMessage(result.status === "processing" ? "Transfer complete. Processing privately." : "Upload complete.");
      setFile(null);
      setTarget(null);
      form.reset();
    } catch (error) {
      if (controller.current !== transfer) return;
      if (transfer.signal.aborted) setMessage("Transfer paused. Resume with the same original file.");
      else {
        const reason = error instanceof Error && !(error instanceof TypeError) ? error.message : "The transfer could not be confirmed.";
        setError(uploadKnown ? reason : `${reason} Check the library for an incomplete upload before starting again.`);
      }
    } finally {
      if (controller.current === transfer) {
        controller.current = null;
        setProgress(null);
        setUploadBusy(false);
        onBusyChange(false);
        onUpdate();
      }
    }
  }

  return <form onSubmit={submit} className="my-6 max-w-xl space-y-3">
    <Field id="shared-media-file" label={target ? "Reselect the original file" : "Choose a video or photo"}>{binding =>
      <input {...binding} ref={fileInput} type="file" accept="video/*,image/jpeg,image/png,image/webp,image/avif,image/gif" disabled={uploading}
        onChange={event => {
          setFile(event.target.files?.[0] ?? null);
          setMessage("");
          setError("");
        }} />
    }</Field>
    {target && !uploading ? <p className="wrap-anywhere text-sm">Resuming {target.filename}</p> : null}
    <div className="flex flex-wrap gap-3">
      <Action type="submit" tone="primary" disabled={!file || uploading} loading={uploading} loadingLabel="Transferring…">
        {target ? "Resume transfer" : "Upload privately"}
      </Action>
      {uploading
        ? <Action type="button" tone="secondary" onClick={() => controller.current?.abort()}>Pause transfer</Action>
        : target ? <Action type="button" tone="secondary" onClick={event => {
          event.currentTarget.form?.reset();
          setFile(null);
          setMessage("");
          setError("");
          setTarget(null);
          fileInput.current?.focus();
        }}>Choose another file</Action> : null}
    </div>
    {uploading ? <div className="flex items-center gap-3 text-sm">
      <progress aria-label="Upload progress" max={100} value={progress} /> {progress}%
    </div> : null}
    {message ? <p className="text-sm" role="status">{message}</p> : null}
    {error ? <p className="text-sm" role="alert">{error}</p> : null}
  </form>;
}
