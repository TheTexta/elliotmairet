"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Asset, createMediaClient } from "@/lib/dextery-media/dextery-media";
import { Action } from "@/lib/shared-cms/react";

type Preview = Awaited<ReturnType<ReturnType<typeof createMediaClient>["preview"]>>;

function VideoPreview({ asset, preview, onError }: { asset: Asset; preview: Preview; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let active = true;
    let release: (() => void) | undefined;
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = preview.playbackUrl;
    } else {
      void import("hls.js").then(({ default: Hls }) => {
        if (!active) return;
        if (!Hls.isSupported()) {
          onError();
          return;
        }
        const hls = new Hls();
        release = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (active && data.fatal) onError(); });
        hls.loadSource(preview.playbackUrl);
        hls.attachMedia(video);
      }).catch(() => { if (active) onError(); });
    }
    return () => {
      active = false;
      release?.();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [preview.playbackUrl, onError]);

  return <video ref={videoRef} className="max-h-[60svh] w-full bg-black" aria-label={`Preview ${asset.filename}`}
    crossOrigin="anonymous" controls playsInline preload="metadata" poster={preview.posterUrl} onError={onError} />;
}

export function SharedMediaPreview({ asset, client }: { asset: Asset; client: ReturnType<typeof createMediaClient> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [request, setRequest] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    void client.preview(asset.id).then(result => {
      if (!current) return;
      const lifetime = Date.parse(result.expiresAt) - Date.now();
      if (!Number.isFinite(lifetime) || lifetime <= 0 || result.id !== asset.id) {
        throw new Error("Shared media did not return a current preview.");
      }
      setPreview(result);
      expiry = setTimeout(() => {
        setPreview(null);
        setError("This preview expired. Refresh it to continue.");
      }, lifetime);
    }).catch(() => {
      if (current) setError("The private preview is unavailable. Refresh it to try again.");
    });
    return () => { current = false; clearTimeout(expiry); };
  }, [asset.id, client, request]);

  function reload() {
    setPreview(null);
    setError("");
    setRequest(value => value + 1);
  }

  const playbackError = useCallback(() => {
    setPreview(null);
    setError("The private preview could not be loaded. Refresh it to try again.");
  }, []);

  return <div className="max-w-3xl space-y-3" aria-busy={!preview && !error}>
    {preview && asset.kind === "video" ? <VideoPreview asset={asset} preview={preview} onError={playbackError} /> : null}
    {preview && (asset.kind === "image" || asset.kind === "gif")
      // Use the short-lived signed URL directly; it must never enter the image optimizer cache.
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={preview.playbackUrl} alt={`Preview ${asset.filename}`} className="max-h-[60svh] max-w-full object-contain" referrerPolicy="no-referrer" onError={playbackError} /> : null}
    {preview && asset.kind === "audio" ? <audio aria-label={`Preview ${asset.filename}`} className="max-w-full" controls
      crossOrigin="anonymous" preload="metadata" src={preview.playbackUrl} onError={playbackError} /> : null}
    {preview && asset.kind === "document" ? <a className="admin-back-link" href={preview.playbackUrl} target="_blank" rel="noreferrer">
      Open private document in a new tab
    </a> : null}
    {!preview && !error ? <p className="text-sm" role="status">Loading private preview…</p> : null}
    {error ? <>
      <p className="text-sm" role="alert">{error}</p>
      <Action type="button" tone="secondary" onClick={reload}>Refresh preview</Action>
    </> : null}
  </div>;
}
