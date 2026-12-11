import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/i18n/I18nProvider";
import { ConfirmDialog, Modal } from "@/components/ui";
import { DriverBadges } from "@/components/ui/DriverBadges";
import { GpuLostNotice } from "@/components/menu/GpuLostNotice";
import { FirstRunWizard } from "@/components/menu/FirstRunWizard";
import { DEFAULT_PLAYER_SETTINGS } from "@/lib/settings/player-settings";
import type { LiveryConfig } from "@/types/f1";
import type { DriverBadge } from "@/lib/net/awards";

const SAMPLE_LIVERY: LiveryConfig = {
  id: "librecorsa",
  name: "LibreCorsa",
  team: "LibreCorsa",
  primary: "#e11d48",
  secondary: "#111827",
  accent: "#facc15",
  number: "1",
};

type Scenario =
  | "none"
  | "modal-basic"
  | "modal-autofocus"
  | "modal-nested-popover"
  | "confirm"
  | "confirm-busy"
  | "gpu-lost"
  | "wizard-again"
  | "badges";

const SAMPLE_BADGES: DriverBadge[] = [
  {
    type: "track_record",
    count: 3,
    boards: [
      { trackId: "rise-motordrome", vehicle: "lc26", lapTimeMs: 72450, drivers: 18 },
      { trackId: "rise-motordrome", vehicle: "bmw-m6-gt3", lapTimeMs: 88120, drivers: 12 },
      { trackId: "monza", vehicle: "lc25", lapTimeMs: 79310, drivers: 9 },
    ],
  },
];

function Harness() {
  const [scenario, setScenario] = useState<Scenario>("none");
  const [settings, setSettings] = useState(DEFAULT_PLAYER_SETTINGS);
  const [removeOpener, setRemoveOpener] = useState(false);
  const [escapedUnderneath, setEscapedUnderneath] = useState(0);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEscapedUnderneath((c) => c + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <I18nProvider>
      <div style={{ padding: 24, fontFamily: "system-ui, sans-serif", background: "#111318", color: "#f1f3f5", minHeight: "100vh" }}>
        <div data-testid="escape-underneath">{escapedUnderneath}</div>
        <button type="button" data-testid="bg-before">
          Background Before
        </button>

        <div data-nav-zone="test-zone" style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "12px 0" }}>
          <button type="button" data-testid="zone-fallback">
            Zone Fallback
          </button>
          {!removeOpener ? (
            <button type="button" data-testid="open-modal-basic" onClick={() => setScenario("modal-basic")}>
              Open Modal Basic
            </button>
          ) : null}
          <button type="button" data-testid="open-modal-autofocus" onClick={() => setScenario("modal-autofocus")}>
            Open Modal AutoFocus
          </button>
          <button type="button" data-testid="open-modal-nested" onClick={() => setScenario("modal-nested-popover")}>
            Open Modal Nested Popover
          </button>
          <button type="button" data-testid="open-confirm" onClick={() => setScenario("confirm")}>
            Open Confirm
          </button>
          <button type="button" data-testid="open-confirm-busy" onClick={() => setScenario("confirm-busy")}>
            Open Confirm Busy
          </button>
          <button type="button" data-testid="open-gpu-lost" onClick={() => setScenario("gpu-lost")}>
            Open GPU Lost
          </button>
          <button type="button" data-testid="open-wizard-again" onClick={() => setScenario("wizard-again")}>
            Open Wizard Again
          </button>
          <button type="button" data-testid="open-badges" onClick={() => setScenario("badges")}>
            Show Badges
          </button>
          <button type="button" data-testid="toggle-remove-opener" onClick={() => setRemoveOpener(true)}>
            Remove Opener
          </button>
        </div>

        <button type="button" data-testid="bg-after">
          Background After
        </button>

        {/* 1. Modal basic with hidden, inert, aria-hidden, disabled, and roving tabindex=-1 controls */}
        <Modal
          open={scenario === "modal-basic"}
          onClose={() => setScenario("none")}
          title="Driver Profile"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button type="button" data-testid="modal-default" data-nav-default="">
              Default Action
            </button>
            <button type="button" data-testid="modal-roving-neg1" tabIndex={-1} role="radio" aria-checked="false">
              Roving Option (-1)
            </button>
            <button type="button" data-testid="modal-hidden" style={{ display: "none" }}>
              Hidden Action
            </button>
            <div aria-hidden="true">
              <button type="button" data-testid="modal-aria-hidden">
                Aria Hidden Action
              </button>
            </div>
            <div
              ref={(el) => {
                if (el) el.setAttribute("inert", "");
              }}
            >
              <button type="button" data-testid="modal-inert">
                Inert Action
              </button>
            </div>
            <button type="button" data-testid="modal-disabled" disabled>
              Disabled Action
            </button>
            <a href="#profile" data-testid="modal-link" onClick={(e) => e.preventDefault()}>
              Profile Link
            </a>
            <button
              type="button"
              data-testid="modal-remove-opener-and-close"
              onClick={() => {
                setRemoveOpener(true);
                setScenario("none");
              }}
            >
              Remove Opener & Close
            </button>
          </div>
        </Modal>

        {/* 1b. Modal with autoFocus input */}
        <Modal
          open={scenario === "modal-autofocus"}
          onClose={() => setScenario("none")}
          title="Rename Driver"
        >
          <input autoFocus data-testid="modal-autofocus-input" defaultValue="Alex" />
          <button type="button" data-testid="modal-save">
            Save
          </button>
        </Modal>

        {/* 6. Nested RecordPopover inside Modal */}
        <Modal
          open={scenario === "modal-nested-popover"}
          onClose={() => setScenario("none")}
          title="Driver Profile With Badges"
          subtitle={
            <DriverBadges
              badges={SAMPLE_BADGES}
              driverName="Alex"
              context={{ scope: "vehicle", vehicle: "lc26" }}
              onOpenBoard={() => {}}
            />
          }
        >
          <button type="button" data-testid="nested-modal-body-btn">
            Modal Body Button
          </button>
        </Modal>

        {/* 2. ConfirmDialog with link, input, disabled button, hidden button */}
        <ConfirmDialog
          open={scenario === "confirm" || scenario === "confirm-busy"}
          title="Reset Bindings?"
          confirmLabel="Reset"
          cancelLabel="Cancel"
          busy={scenario === "confirm-busy"}
          onConfirm={() => setScenario("none")}
          onCancel={() => setScenario("none")}
        >
          <span>
            Review{" "}
            <a href="#help" data-testid="confirm-link" onClick={(e) => e.preventDefault()}>
              binding help
            </a>{" "}
            or note{" "}
            <input type="text" data-testid="confirm-input" aria-label="Note" />
            <button type="button" data-testid="confirm-hidden-btn" style={{ display: "none" }}>
              Hidden
            </button>
          </span>
        </ConfirmDialog>

        {/* 3. GpuLostNotice */}
        {scenario === "gpu-lost" ? (
          <GpuLostNotice
            kind="lost"
            canLower={true}
            onLower={() => setScenario("none")}
            onRetry={() => setScenario("none")}
            onReloadPage={() => setScenario("none")}
          />
        ) : null}

        {/* 4. FirstRunWizard in mode="again" */}
        {scenario === "wizard-again" ? (
          <FirstRunWizard
            mode="again"
            settings={settings}
            onChangeSettings={setSettings}
            carId="lc26"
            vehicleModel="lc26"
            onChangeCar={() => {}}
            selectedLivery={SAMPLE_LIVERY}
            onChangeLivery={() => {}}
            assistPreset="semi_pro"
            onChangeAssistPreset={() => {}}
            showRacingLine={true}
            onSetRacingLine={() => {}}
            gamepadAssist={true}
            onSetGamepadAssist={() => {}}
            autoGearbox={true}
            onSetAutoGearbox={() => {}}
            gamepadRumble={true}
            onToggleGamepadRumble={() => {}}
            mouseSteerEnabled={false}
            onSetMouseSteer={() => {}}
            cameraMode="chase"
            onChangeCameraMode={() => {}}
            onFinish={() => setScenario("none")}
            onExit={() => setScenario("none")}
          />
        ) : null}

        {/* 5. Standalone DriverBadges with multiple Fastest Lap pills + scoped toggle popover */}
        {scenario === "badges" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
            <div data-testid="badges-multi-container">
              <DriverBadges
                badges={SAMPLE_BADGES}
                driverName="Alex"
                context={{ scope: "all" }}
                onOpenBoard={() => {}}
              />
            </div>
            <div data-testid="badges-scoped-container">
              <DriverBadges
                badges={SAMPLE_BADGES}
                driverName="Alex"
                context={{ scope: "class", classId: "f1" }}
                onOpenBoard={() => {}}
              />
            </div>
          </div>
        ) : null}
      </div>
    </I18nProvider>
  );
}

const el = document.getElementById("root")!;
createRoot(el).render(<Harness />);
