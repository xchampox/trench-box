import { BattlefieldCanvas } from "./engine/canvas";
import { EngineStore } from "./engine/state";
import { v1_0Ruleset } from "./rulesets/v1_0";
import "./style.css";
import { RightSidebar, type ToastTone } from "./ui/rightSidebar";
import { SpawnerDrawer } from "./ui/spawnerDrawer";
import { TopBar } from "./ui/topBar";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function bootstrap(): void {
  const appRoot = document.querySelector<HTMLDivElement>("#app");
  if (!appRoot) {
    throw new Error("Missing #app container");
  }

  appRoot.innerHTML = `
    <div class="app-shell">
      <header id="top-bar" class="top-bar"></header>
      <div class="workspace-body">
        <aside id="spawner-drawer" class="side-drawer"></aside>
        <main id="canvas-stage" class="canvas-stage"></main>
        <aside id="inspector-sidebar" class="side-drawer right-drawer"></aside>
      </div>
    </div>

    <div id="clear-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="clear-modal-title">
      <div class="modal-dialog">
        <h3 id="clear-modal-title">Clear / New Table?</h3>
        <p>
          Reset the battlefield to a clean blank board? All tokens, terrain polygons, deployment zones, and markers will be cleared.
          <br /><br />
          <em>Tip: You can still press <kbd>Ctrl+Z</kbd> immediately afterward to undo.</em>
        </p>
        <div class="modal-actions">
          <button type="button" id="modal-cancel-clear" class="action-btn ghost-btn">Cancel</button>
          <button type="button" id="modal-confirm-clear" class="action-btn danger-btn">Clear Table</button>
        </div>
      </div>
    </div>

    <div id="paste-state-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="paste-modal-title">
      <div class="modal-dialog paste-modal-dialog">
        <h3 id="paste-modal-title">Paste STATE JSON</h3>
        <p>
          Paste a compact <code>STATE</code> JSON string or <code>.tc-match.json</code> payload below. Validated state pushes onto the Undo stack (<kbd>Ctrl+Z</kbd> reverts).
        </p>
        <textarea
          id="paste-state-textarea"
          class="field-input paste-textarea"
          rows="8"
          spellcheck="false"
          placeholder='{"schemaVersion":1,"rulesetId":"v1_0",...}'
        ></textarea>
        <div id="paste-state-error" class="paste-error-banner hidden"></div>
        <div class="modal-actions paste-modal-actions">
          <button type="button" id="modal-read-clipboard" class="action-btn secondary-btn compact-btn">
            📋 Read Clipboard
          </button>
          <div class="modal-actions-right">
            <button type="button" id="modal-cancel-paste" class="action-btn ghost-btn">Cancel</button>
            <button type="button" id="modal-confirm-paste" class="action-btn primary-btn">Apply STATE</button>
          </div>
        </div>
      </div>
    </div>

    <div id="toast-container" class="toast-container" aria-live="polite"></div>
  `;

  const topBarEl = appRoot.querySelector<HTMLElement>("#top-bar")!;
  const leftDrawerEl = appRoot.querySelector<HTMLElement>("#spawner-drawer")!;
  const canvasStageEl = appRoot.querySelector<HTMLElement>("#canvas-stage")!;
  const rightSidebarEl =
    appRoot.querySelector<HTMLElement>("#inspector-sidebar")!;
  const clearModalEl = appRoot.querySelector<HTMLDivElement>("#clear-modal")!;
  const pasteModalEl =
    appRoot.querySelector<HTMLDivElement>("#paste-state-modal")!;
  const pasteTextareaEl = appRoot.querySelector<HTMLTextAreaElement>(
    "#paste-state-textarea"
  )!;
  const pasteErrorEl =
    appRoot.querySelector<HTMLDivElement>("#paste-state-error")!;
  const toastContainerEl =
    appRoot.querySelector<HTMLDivElement>("#toast-container")!;

  const showToast = (message: string, tone: ToastTone = "info"): void => {
    const item = document.createElement("div");
    item.className = `toast-item toast-${tone}`;
    item.textContent = message;
    toastContainerEl.appendChild(item);

    window.setTimeout(() => {
      item.classList.add("toast-fade");
      window.setTimeout(() => item.remove(), 240);
    }, 3400);
  };

  const store = new EngineStore(v1_0Ruleset);

  let topBar: TopBar | null = null;

  const canvas = new BattlefieldCanvas(canvasStageEl, store, (telemetry) => {
    topBar?.updateTelemetry(telemetry);
  });

  const openClearModal = (): void => {
    clearModalEl.classList.remove("hidden");
  };

  const closeClearModal = (): void => {
    clearModalEl.classList.add("hidden");
  };

  const openPasteModal = (): void => {
    pasteErrorEl.classList.add("hidden");
    pasteErrorEl.textContent = "";
    pasteModalEl.classList.remove("hidden");
    pasteTextareaEl.focus();
    pasteTextareaEl.select();
  };

  const closePasteModal = (): void => {
    pasteModalEl.classList.add("hidden");
    pasteErrorEl.classList.add("hidden");
    pasteErrorEl.textContent = "";
  };

  topBar = new TopBar(topBarEl, store, {
    onFitBoard: () => canvas.fitBoard(),
    onToggleLeftDrawer: () => {
      leftDrawerEl.classList.toggle("collapsed");
    },
    onToggleRightSidebar: () => {
      rightSidebarEl.classList.toggle("collapsed");
    },
    onRequestClearTable: () => openClearModal(),
  });

  new SpawnerDrawer(leftDrawerEl, store);
  new RightSidebar(rightSidebarEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
    onOpenPasteModal: () => openPasteModal(),
  });

  // Sync initial zoom telemetry
  topBar.updateTelemetry({
    cursorWorld: null,
    inBounds: false,
    zoomPercent: canvas.getZoomPercent(),
  });

  // Clear Table confirmation modal handlers
  appRoot
    .querySelector<HTMLButtonElement>("#modal-cancel-clear")!
    .addEventListener("click", () => closeClearModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-confirm-clear")!
    .addEventListener("click", () => {
      store.clearTable();
      closeClearModal();
      showToast("Cleared table to blank board (Ctrl+Z to undo).", "info");
    });

  clearModalEl.addEventListener("click", (e) => {
    if (e.target === clearModalEl) {
      closeClearModal();
    }
  });

  // Paste STATE modal handlers
  appRoot
    .querySelector<HTMLButtonElement>("#modal-cancel-paste")!
    .addEventListener("click", () => closePasteModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-read-clipboard")!
    .addEventListener("click", async () => {
      try {
        const clipText = await navigator.clipboard.readText();
        pasteTextareaEl.value = clipText;
        pasteErrorEl.classList.add("hidden");
        pasteTextareaEl.focus();
      } catch {
        pasteErrorEl.textContent =
          "Browser blocked direct clipboard read — press Ctrl+V inside the text box.";
        pasteErrorEl.classList.remove("hidden");
        pasteTextareaEl.focus();
      }
    });

  appRoot
    .querySelector<HTMLButtonElement>("#modal-confirm-paste")!
    .addEventListener("click", () => {
      const res = store.importMatchStateJson(pasteTextareaEl.value);
      if (!res.ok) {
        pasteErrorEl.textContent = res.error;
        pasteErrorEl.classList.remove("hidden");
        showToast(`Invalid STATE JSON: ${res.error}`, "error");
        return;
      }
      pasteTextareaEl.value = "";
      closePasteModal();
      showToast("Applied STATE JSON (press Ctrl+Z to undo).", "success");
    });

  pasteModalEl.addEventListener("click", (e) => {
    if (e.target === pasteModalEl) {
      closePasteModal();
    }
  });

  // Global keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    canvas.setShiftPressed(e.shiftKey);

    const clearOpen = !clearModalEl.classList.contains("hidden");
    const pasteOpen = !pasteModalEl.classList.contains("hidden");
    if (clearOpen || pasteOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (clearOpen) closeClearModal();
        if (pasteOpen) closePasteModal();
      }
      return;
    }

    // Escape mid-drag cancels active drag cleanly with zero Undo entry
    if (e.key === "Escape") {
      if (canvas.cancelActiveDrag()) {
        e.preventDefault();
        return;
      }
      if (!isEditableElement(e.target)) {
        if (store.getSelection()) {
          store.selectEntity(null);
        } else if (store.getLoSPair()) {
          store.clearLoSPair();
        }
      }
      return;
    }

    // Backspace mid-unit-drag removes the most recent waypoint (never deletes dragged token)
    if (canvas.isDraggingUnit()) {
      if (e.key === "Backspace") {
        e.preventDefault();
        canvas.popDragWaypoint();
        return;
      }
      if (e.key === "Delete") {
        e.preventDefault();
        return;
      }
    }

    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    // Undo: Ctrl+Z
    if (ctrlOrMeta && !e.shiftKey && e.key.toLowerCase() === "z") {
      if (!isEditableElement(e.target) && !canvas.isDraggingUnit()) {
        e.preventDefault();
        store.undo();
      }
      return;
    }

    // Redo: Ctrl+Y or Ctrl+Shift+Z
    if (
      (ctrlOrMeta && e.key.toLowerCase() === "y") ||
      (ctrlOrMeta && e.shiftKey && e.key.toLowerCase() === "z")
    ) {
      if (!isEditableElement(e.target) && !canvas.isDraggingUnit()) {
        e.preventDefault();
        store.redo();
      }
      return;
    }

    if (isEditableElement(e.target)) {
      return;
    }

    if (e.code === "Space") {
      e.preventDefault();
      canvas.setSpacePressed(true);
      return;
    }

    if (e.key.toLowerCase() === "q") {
      e.preventDefault();
      canvas.rotateActiveOrHovered(e.shiftKey ? -45 : -15);
      return;
    }

    if (e.key.toLowerCase() === "e") {
      e.preventDefault();
      canvas.rotateActiveOrHovered(e.shiftKey ? 45 : 15);
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      if (store.deleteSelectedEntity()) {
        e.preventDefault();
      }
      return;
    }
  });

  window.addEventListener("keyup", (e) => {
    canvas.setShiftPressed(e.shiftKey);
    if (e.code === "Space") {
      canvas.setSpacePressed(false);
    }
  });

  window.addEventListener("blur", () => {
    canvas.setSpacePressed(false);
    canvas.setShiftPressed(false);
  });
}

bootstrap();
