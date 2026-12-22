"use client";

import { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Modal, TextField } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { CURSOR_ROW } from "@/components/ui/styles";
import type { SettingsEnv } from "./env";
import type { Category, SettingsCategory } from "./sections";
import styles from "./SettingsScreen.module.css";

export interface SettingsDestination {
  category: SettingsCategory;
  tab: string;
  /** Either a definition's stable ID or a translated heading for a bespoke control. */
  row?: string;
  label: string;
}

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function matches(categories: Category[], env: SettingsEnv, query: string) {
  const phrase = normalize(query);
  const words = phrase.split(" ").filter(Boolean);
  const found: (SettingsDestination & { path: string; icon: Category["icon"]; rank: number })[] = [];
  // Enter opens the first result. Prefer a visible name to a match inside another word or an internal ID.
  const rank = (label: string) => {
    const text = normalize(label);
    if (!phrase || text === phrase) return 0;
    if (text.startsWith(phrase)) return 1;
    if (text.includes(" " + phrase)) return 2;
    if (words.every((word) => text.includes(word))) return 3;
    return 4;
  };
  for (const category of categories) {
    for (const tab of category.tabs) {
      const base = { category: category.id, tab: tab.id, icon: category.icon };
      const context = normalize(category.label + " " + tab.label);
      const remaining = words.filter((word) => !context.includes(word));
      // A whole section matched. Offer each destination once, rather than listing every setting it contains.
      if (!remaining.length) {
        found.push({ ...base, path: category.label === tab.label ? category.summary?.join(", ") ?? "" : category.label, label: tab.label, rank: rank(tab.label) });
        continue;
      }
      for (const entry of tab.entries?.(env) ?? []) {
        if (typeof entry !== "string" && entry.hidden?.(env)) continue;
        const label = typeof entry === "string" ? entry : entry.label;
        const row = typeof entry === "string" ? undefined : entry.id;
        const text = normalize(label + " " + (row ?? "").replace(/([a-z])([A-Z])/g, "$1 $2"));
        if (!remaining.every((word) => text.includes(word))) continue;
        const path = category.label === tab.label ? category.label : category.label + " / " + tab.label;
        // Steering has two sets of identically named sliders.
        const device = row?.startsWith("keyboard-") ? "keyboard" : row?.startsWith("controller-") ? "controller" : null;
        const suffix = device ? categories.find((c) => c.id === "controls")?.tabs.find((t) => t.id === device)?.label : "";
        found.push({ ...base, label, row, path: suffix ? path + " / " + suffix : path, rank: rank(label) });
      }
    }
  }
  return found.sort((a, b) => a.rank - b.rank);
}

export function SettingsSearch({ categories, env, onPick, onClose }: {
  categories: Category[];
  env: SettingsEnv;
  onPick: (to: SettingsDestination) => void;
  onClose: () => void;
}) {
  const tx = useTranslations("settings.screen");
  const browser = useTranslations("menu.browser");
  const [query, setQuery] = useState("");
  const results = matches(categories, env, query);
  return (
    <Modal open title={tx("search")} size="md" onClose={onClose}>
      <TextField
        data-nav-default=""
        label={tx("search")}
        hideLabel
        type="search"
        autoComplete="off"
        placeholder={tx("search")}
        value={query}
        icon={<Icon name="search" />}
        onChange={setQuery}
        onKeyDown={(e) => {
          if (e.key === "Enter" && results[0] && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onPick(results[0]);
          }
        }}
      />
      <div className={styles.matches} data-nav-scroll="">
        {results.length === 0 ? <p role="status" className="lc-body p-2">{browser("noMatches", { query })}</p> : null}
        {results.map((item) => (
          <button
            type="button"
            key={[item.category, item.tab, item.row ?? item.label].join("/")}
            className={`${styles.link} ${CURSOR_ROW}`}
            onClick={() => onPick(item)}
          >
            <Icon name={item.icon} size="md" />
            <span>
              <span className="lc-row-label">{item.label}</span>
              <span className="lc-hint">{item.path}</span>
            </span>
            <Icon name="next" />
          </button>
        ))}
      </div>
    </Modal>
  );
}
