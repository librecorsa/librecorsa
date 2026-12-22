"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, ProgressBar, SettingRow } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { SettingsCard } from "@/components/settings/fields";
import { changeOffline, desktopHas, planOffline, readOffline, type OfflineStatus } from "@/lib/desktop/desktop-api";
import { formatDownloadSize } from "@/lib/downloads";

/** How often a running check or download is asked about */
const POLL_MS = 1000;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const size = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : (formatDownloadSize(bytes) ?? "0 MB"));

/**
 * Settings > Display > Desktop app > Offline play, under an lc-desktop that keeps the site's files (its "keeps-files"
 * feature; nothing shows anywhere else, or in an app without a site): "Download all" puts every car, circuit and the
 * music on this computer (the size asked about first), with progress, Cancel and Resume; what is kept, and removing it.
 * The download is lc-desktop's: it goes on while the window shows something else, and stops when the app quits.
 */
export function DesktopOfflineSettings() {
  const tx = useTranslations("settings.desktop");
  const [status, setStatus] = useState<OfflineStatus | null>(null);
  /** The page is putting the list of files together */
  const [listing, setListing] = useState(false);
  /** "Download all" was pressed: the size is asked about once the check is done */
  const [wanted, setWanted] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** The launcher is removing what is kept: thousands of files take a while */
  const [clearing, setClearing] = useState(false);
  /** Some of the lists of files couldn't be read */
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = status?.phase === "checking" || status?.phase === "downloading";

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!(await desktopHas("keeps-files"))) return;
      const next = await readOffline().catch(() => null);
      if (live && next) setStatus(next);
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = setInterval(() => {
      void readOffline()
        .then((next) => live && setStatus(next))
        .catch(() => {});
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [running]);

  if (!status) return null;

  const run = async (call: () => Promise<OfflineStatus>): Promise<void> => {
    setError(null);
    try {
      setStatus(await call());
    } catch (err) {
      setError(tx("offlineFailed", { error: messageOf(err) }));
      // A refused start says why in the status
      await readOffline().then(setStatus, () => {});
    }
  };

  const downloadAll = async (): Promise<void> => {
    setWanted(true);
    // Already checked and waiting: ask again without listing
    if (status.phase === "ready") return;
    setListing(true);
    await run(async () => {
      const { offlineFiles } = await import("@/lib/desktop/offline-files");
      const { files, unreadable } = await offlineFiles();
      setUnread(unreadable.length > 0);
      return planOffline(files);
    });
    setListing(false);
  };

  const { phase, reason, kept } = status;
  const kept_free = size(status.keepFree);
  const free = status.free === null ? "?" : size(status.free);
  let hint: string;
  if (!status.canDownload) hint = tx("offlineStartedOffline");
  else if (listing) hint = tx("offlineListing");
  else if (phase === "checking") hint = tx("offlineChecking", { done: status.done, total: status.files });
  else if (phase === "downloading") hint = tx("offlineDownloading", { done: size(status.bytesDone), total: size(status.bytes) });
  else if (phase === "done") hint = status.failed === 0 ? tx("offlineDone") : tx("offlineSomeFailed", { count: status.failed });
  else if (phase === "cancelled") hint = tx("offlineCancelled");
  else if (phase === "failed" && reason === "offline") hint = tx("offlineUnreachable");
  else if (phase === "failed" && reason === "space") hint = tx("offlineNoSpace", { size: size(status.bytes), keep: kept_free, free });
  else if (phase === "failed" && reason === "disk") hint = tx("offlineDiskFailed");
  else if (phase === "failed") hint = tx("offlineSomeFailed", { count: status.failed });
  else hint = tx("offlineAllHint");

  const progress =
    phase === "downloading" && status.bytes > 0
      ? Math.min(1, status.bytesDone / status.bytes)
      : phase === "checking" && status.files > 0
        ? status.done / status.files
        : null;

  return (
    <SettingsCard title={tx("offline")} description={tx("offlineNote")}>
      <SettingRow label={tx("offlineAll")} hint={hint} hintLive="polite">
        <span className="flex flex-wrap justify-end gap-2">
          {running ? (
            <Button size="sm" variant="secondary" onClick={() => void run(() => changeOffline("cancel"))}>
              {tx("offlineCancel")}
            </Button>
          ) : (
            <>
              {status.resumable && status.canDownload && !clearing ? (
                <Button size="sm" variant="secondary" onClick={() => void run(() => changeOffline("start"))}>
                  {tx("offlineResume")}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                icon={<Icon name="download" />}
                loading={listing}
                disabled={clearing}
                disabledReason={status.canDownload ? undefined : tx("offlineStartedOffline")}
                onClick={() => void downloadAll()}
              >
                {tx("offlineAll")}
              </Button>
            </>
          )}
        </span>
      </SettingRow>
      {running && progress !== null ? <ProgressBar value={progress} label={hint} tone="info" /> : null}
      {unread && !running ? <p className="lc-hint m-0">{tx("offlineUnread")}</p> : null}
      <SettingRow label={tx("offlineKept")} hint={kept.files > 0 ? tx("offlineKeptSize", { size: size(kept.bytes) }) : tx("offlineKeptNone")}>
        <Button
          size="sm"
          variant="secondary"
          loading={clearing}
          disabledReason={running ? tx("offlineBusy") : kept.files === 0 ? tx("offlineKeptNone") : undefined}
          onClick={() => setRemoving(true)}
        >
          {tx("offlineRemove")}
        </Button>
      </SettingRow>
      {error ? (
        <p role="alert" className="lc-hint m-0 text-lc-caution">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={wanted && phase === "ready"}
        tone="info"
        title={tx("offlineConfirmTitle", { size: size(status.bytes) })}
        confirmLabel={tx("offlineConfirmLabel")}
        onConfirm={() => {
          setWanted(false);
          void run(() => changeOffline("start"));
        }}
        onCancel={() => setWanted(false)}
      >
        {tx("offlineConfirm", { files: status.files, free, keep: kept_free })}
      </ConfirmDialog>
      <ConfirmDialog
        open={removing}
        title={tx("offlineRemoveTitle")}
        confirmLabel={tx("offlineRemove")}
        onConfirm={() => {
          setRemoving(false);
          setClearing(true);
          void run(() => changeOffline("remove")).finally(() => setClearing(false));
        }}
        onCancel={() => setRemoving(false)}
      >
        {tx("offlineRemoveBody", { size: size(kept.bytes) })}
      </ConfirmDialog>
    </SettingsCard>
  );
}
