"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { Button, ConfirmDialog, EmptyState, TextField, notify } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons/Icon";
import { Clipped } from "@/components/board/Clipped";
import { focusOnHover } from "@/components/menu/useFocusNav";
import { carById, resolveCarId } from "@/lib/cars/car-registry";
import { deliverReplayFile, listReplays, renameReplay, deleteReplay, replayFileBytes, replayStorageFree, REPLAY_NAME_MAX, type SavedReplayEntry } from "@/lib/replay/replay-library";
import { REPLAY_FILE_EXT, type ReplayHeader } from "@/lib/sim/replay-file";

export interface ReplaysPanelProps {
  /** Why nothing can be watched now (in a room or entered in a race); null when it can */
  blocked: string | null;
  /** The replay being opened (its library id, or "file") */
  opening: string | null;
  onWatch: (entry: SavedReplayEntry) => void;
  onOpenFile: (file: File) => void;
}

/** A replay's length as m:ss */
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function useSizeText() {
  const format = useFormatter();
  return useCallback(
    (bytes: number) =>
      bytes < 1_000_000
        ? format.number(Math.max(1, Math.round(bytes / 1000)), { style: "unit", unit: "kilobyte" })
        : bytes < 1_000_000_000
          ? format.number(bytes / 1_000_000, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 })
          : format.number(bytes / 1_000_000_000, { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 }),
    [format]
  );
}

/** The car's name as the menus have it, or the id where this copy lacks the car */
const carTitle = (header: ReplayHeader): string => {
  const id = resolveCarId(header.driver.carId);
  return id ? carById(id).title : header.driver.carId;
};

/**
 * The replays saved on this device: watch, rename, download and delete them, or open one from a file. Nothing here
 * leaves the browser (replay-library.ts)
 */
export const ReplaysPanel: React.FC<ReplaysPanelProps> = ({ blocked, opening, onWatch, onOpenFile }) => {
  const tx = useTranslations("menu.replays");
  const format = useFormatter();
  const size = useSizeText();
  const [entries, setEntries] = useState<SavedReplayEntry[] | null | undefined>(undefined);
  const [free, setFree] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<SavedReplayEntry | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    setEntries(await listReplays());
    setFree(await replayStorageFree());
  }, []);
  useEffect(() => void refresh(), [refresh]);

  const nameOf = (e: SavedReplayEntry) => e.name || [e.header.track.name, e.header.track.layout].filter(Boolean).join(" ");

  const download = async (entry: SavedReplayEntry) => {
    const bytes = await replayFileBytes(entry.id);
    if (!bytes) {
      notify({ tone: "caution", title: tx("errors.gone") });
      void refresh();
      return;
    }
    deliverReplayFile(bytes, entry.header, entry.name);
  };

  const saveName = async () => {
    if (!renaming) return;
    const { id } = renaming;
    if (!(await renameReplay(id, renaming.name))) {
      const there = (await listReplays())?.some((e) => e.id === id);
      notify({ tone: there ? "danger" : "caution", title: tx(there ? "saveFailed" : "errors.gone") });
    }
    setRenaming(null);
    void refresh();
  };

  const remove = async () => {
    if (!removing) return;
    if (!(await deleteReplay(removing.id))) notify({ tone: "danger", title: tx("errors.delete") });
    setRemoving(null);
    void refresh();
  };

  return (
    <div className="flex flex-col gap-3.5">
      <p className="lc-body m-0 max-w-[70ch]">{tx("intro")}</p>
      {blocked ? <p className="lc-hint m-0 font-medium text-lc-caution">{blocked}</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          size="md"
          variant="secondary"
          icon={<Icon name="importFile" />}
          loading={opening === "file"}
          disabled={blocked !== null || opening !== null}
          onClick={() => picker.current?.click()}
        >
          {tx("openFile")}
        </Button>
        <p className="lc-hint m-0 max-w-[48ch] phone:hidden">{tx("dropHint", { ext: `.${REPLAY_FILE_EXT}` })}</p>
        <input
          ref={picker}
          type="file"
          accept={`.${REPLAY_FILE_EXT},application/octet-stream`}
          className="hidden"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) onOpenFile(file);
          }}
        />
      </div>

      {entries === undefined ? null : entries === null ? (
        <EmptyState icon={<Icon name="replay" />}>{tx("unavailable")}</EmptyState>
      ) : entries.length === 0 ? (
        <EmptyState icon={<Icon name="replay" />}>{tx("empty")}</EmptyState>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-lc-line py-3">
              {renaming?.id === e.id ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-end gap-2"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    void saveName();
                  }}
                >
                  <TextField
                    className="min-w-[12rem] flex-1"
                    label={tx("nameLabel")}
                    value={renaming.name}
                    maxLength={REPLAY_NAME_MAX}
                    autoFocus
                    placeholder={nameOf({ ...e, name: "" })}
                    onChange={(name) => setRenaming({ id: e.id, name })}
                    onKeyDown={(ev) => {
                      if (ev.key !== "Escape") return;
                      // The field first: Esc would close the panel under it
                      ev.stopPropagation();
                      setRenaming(null);
                    }}
                  />
                  <Button type="submit" size="md" variant="primary">
                    {tx("saveName")}
                  </Button>
                  <Button size="md" variant="ghost" onClick={() => setRenaming(null)}>
                    {tx("cancel")}
                  </Button>
                </form>
              ) : (
                <>
                  <span className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2 font-semibold text-lc-chalk">
                      <Clipped text={nameOf(e)} className="truncate" />
                      <Badge size="sm" tone="neutral" variant="outline">
                        {tx(`kind.${e.header.kind}`)}
                      </Badge>
                    </span>
                    <span className="lc-hint break-words">
                      {[
                        e.name ? [e.header.track.name, e.header.track.layout].filter(Boolean).join(" ") : null,
                        carTitle(e.header),
                        tx("cars", { count: e.header.cars.length }),
                        clock(e.header.durationS),
                        size(e.size),
                        format.dateTime(e.header.savedAtMs || e.addedAtMs, { dateStyle: "medium", timeStyle: "short" }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="md"
                      variant="primary"
                      icon={<Icon name="play" />}
                      aria-label={tx("watchNamed", { name: nameOf(e) })}
                      loading={opening === e.id}
                      disabled={blocked !== null || opening !== null}
                      onPointerEnter={focusOnHover}
                      onClick={() => onWatch(e)}
                    >
                      {tx("watch")}
                    </Button>
                    <Button size="md" variant="secondary" icon={<Icon name="download" />} aria-label={tx("downloadNamed", { name: nameOf(e) })} onClick={() => void download(e)}>
                      {tx("download")}
                    </Button>
                    <Button size="md" variant="ghost" icon={<Icon name="edit" />} aria-label={tx("renameNamed", { name: nameOf(e) })} onClick={() => setRenaming({ id: e.id, name: e.name })}>
                      {tx("rename")}
                    </Button>
                    <Button size="md" variant="ghost" icon={<Icon name="delete" />} aria-label={tx("deleteNamed", { name: nameOf(e) })} onClick={() => setRemoving(e)}>
                      {tx("delete")}
                    </Button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {entries && entries.length > 0 ? (
        <p className="lc-hint m-0 border-t border-lc-line pt-3">
          {tx("used", { count: entries.length, size: size(entries.reduce((sum, e) => sum + e.size, 0)) })}
          {free !== null ? ` ${tx("free", { size: size(free) })}` : ""}
        </p>
      ) : null}
      <p className="lc-hint m-0 max-w-[70ch]">{tx("shared")}</p>

      <ConfirmDialog
        open={removing !== null}
        title={tx("deleteTitle", { name: removing ? nameOf(removing) : "" })}
        confirmLabel={tx("delete")}
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      >
        {tx("deleteBody")}
      </ConfirmDialog>
    </div>
  );
};
