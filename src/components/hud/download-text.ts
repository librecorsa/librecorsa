import { deliverFile } from "@/lib/desktop/player-files";
import type { PlayerFolder } from "@/lib/desktop/desktop-api";

/**
 * Saves text as a file: the browser downloads it, the desktop app puts it in `folder` of Documents/LibreCorsa. False
 * when the browser refuses
 */
export function downloadText(folder: PlayerFolder, text: string, type: string, fileName: string): boolean {
  try {
    const blob = new Blob([text], { type });
    let ok = true;
    deliverFile(folder, fileName, blob, () => {
      try {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        ok = false;
      }
    });
    return ok;
  } catch {
    return false;
  }
}
