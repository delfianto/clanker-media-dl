import { injectHosterStyles } from "../../content/shared/gallery-ui";
import { isMDMessage } from "../../content/shared/message-data";
import type { MDGalleryStartRequest } from "../../types/messages";
import type { MDConfig } from "../../types/global";
import { carouselItems, collectCarousel, readGalleryCard, type CivitaiMedia } from "./carousel";
import { carouselSubfolder, readSelectedModelVariant } from "./folders";

export function modelGallerySelection(getConfig: () => MDConfig, signal: AbortSignal): () => void {
  injectHosterStyles(
    "civitai-selection",
    `
    .md-civitai-tick { appearance:none; display:grid; place-items:center; flex:none; align-self:flex-end;
      position:relative; width:30px; height:30px; margin:0; padding:0; border:0; background:transparent; cursor:pointer; }
    .md-civitai-tick::before { content:""; grid-area:1/1; width:16px; height:16px; box-sizing:border-box;
      border:1px solid #fffc; border-radius:4px; background:#181a1d55; box-shadow:0 1px 2px #0005; }
    .md-civitai-tick:hover::before { background:#181a1d99; border-color:white; }
    .md-civitai-tick:checked::before { background:var(--mantine-color-blue-filled,#228be6); border-color:white; }
    .md-civitai-tick:checked::after { content:""; grid-area:1/1; width:5px; height:9px;
      border:solid white; border-width:0 1.5px 1.5px 0; transform:translateY(-1px) rotate(45deg); }
    .md-civitai-tick:focus-visible { outline:2px solid var(--mantine-color-blue-3,#74c0fc); border-radius:5px; }
    .md-civitai-tick[data-overlay] { position:absolute; top:8px; right:8px; z-index:4; }
    .md-civitai-selection { position:fixed; z-index:200; bottom:18px; left:50%; transform:translateX(-50%);
      display:flex; align-items:center; gap:10px; max-width:95vw; padding:8px 12px; border-radius:10px;
      color:var(--mantine-color-text); background:var(--mantine-color-body,#fff);
      border:1px solid var(--mantine-color-default-border,#888); box-shadow:0 4px 20px #0004; font:inherit; }
    .md-civitai-selection button { border:0; border-radius:6px; font:inherit; font-weight:600;
      padding:5px 12px; cursor:pointer; color:white; background:var(--mantine-color-blue-filled,#228be6); }
    .md-civitai-selection button:last-child { background:transparent; color:inherit; }
    .md-civitai-selection button:disabled { opacity:.55; cursor:default; }
  `,
  );
  const selected = new Map<string, { controller: AbortController; images?: CivitaiMedia[] }>();
  const bar = document.createElement("div");
  bar.className = "md-civitai-selection";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const download = document.createElement("button");
  const clear = document.createElement("button");
  download.type = clear.type = "button";
  download.textContent = "Download selected";
  clear.textContent = "Clear";
  bar.append(status, download, clear);
  let scope = "";
  let notice = "";
  let job = "";
  let lastPoll = 0;

  function render() {
    if (!scope || (!selected.size && !notice)) {
      bar.remove();
      return;
    }
    const loading = [...selected.values()].some((entry) => !entry.images);
    status.textContent = notice || (loading ? "Loading carousel…" : `${selected.size} selected`);
    download.disabled = !!job || loading || !selected.size;
    clear.disabled = !!job;
    if (!bar.isConnected) document.body.append(bar);
  }

  function reset() {
    for (const entry of selected.values()) entry.controller.abort();
    selected.clear();
    notice = job = "";
    for (const input of document.querySelectorAll<HTMLInputElement>(".md-civitai-tick"))
      input.checked = false;
    bar.remove();
  }
  clear.onclick = reset;
  signal.addEventListener(
    "abort",
    () => {
      reset();
      document.querySelectorAll(".md-civitai-tick").forEach((input) => input.remove());
    },
    { once: true },
  );

  function read(viewport: Element) {
    const link = viewport.querySelector('a[href*="/images/"], [class*="_link"]');
    return link && readGalleryCard(link);
  }

  async function toggle(input: HTMLInputElement, viewport: Element) {
    const card = read(viewport);
    if (!card || job || card.key !== input.dataset["key"]) {
      input.checked = false;
      return;
    }
    notice = "";
    if (!input.checked) {
      selected.get(card.key)?.controller.abort();
      selected.delete(card.key);
      render();
      return;
    }
    const entry: { controller: AbortController; images?: CivitaiMedia[] } = {
      controller: new AbortController(),
    };
    selected.set(card.key, entry);
    render();
    try {
      entry.images = await collectCarousel(
        () => {
          const current = viewport.isConnected && read(viewport);
          return current && current.key === card.key ? current.state : null;
        },
        () => {},
        entry.controller.signal,
      );
    } catch (error) {
      if (entry.controller.signal.aborted) return;
      selected.delete(card.key);
      input.checked = false;
      notice = `Could not select ${card.key}. ${error instanceof Error ? error.message : String(error)}`;
    }
    render();
  }

  download.onclick = (event) => {
    if (job || !selected.size || [...selected.values()].some((entry) => !entry.images)) return;
    try {
      const items = carouselItems(
        [...selected.values()].flatMap((entry) => entry.images ?? []),
        location.origin,
      );
      const config = getConfig();
      const request: MDGalleryStartRequest = {
        type: "MD_GALLERY_START",
        jobId: crypto.randomUUID(),
        hosterId: "civitai",
        items,
        subfolder: carouselSubfolder(
          `Civitai model ${scope.split("/")[0]} - selected`,
          readSelectedModelVariant(),
          items.length,
          config,
        ),
        maxParallelImg: config.maxParallelImg,
        maxParallelVid: config.maxParallelVid,
        ...(event.shiftKey ? { skipExistingFiles: false } : {}),
      };
      job = request.jobId;
      notice = `Queuing ${items.length} files…`;
      window.postMessage(request, "*");
    } catch (error) {
      job = "";
      notice = error instanceof Error ? error.message : String(error);
    }
    render();
  };
  window.addEventListener(
    "message",
    (event) => {
      if (!job || event.source !== window || !isMDMessage(event.data) || event.data.jobId !== job)
        return;
      const data = event.data;
      if (data.type === "MD_GALLERY_ERROR") {
        job = "";
        notice = `Could not queue downloads: ${data.error}`;
      } else if (data.type === "MD_JOB_PROGRESS") {
        notice = `${data.completedCount}/${data.totalCount} files processed`;
        if (data.status === "done") {
          reset();
          notice = `Completed ${data.completedCount} files (${data.skippedCount ?? 0} skipped)`;
        } else if (data.status === "error" || data.status === "canceled") {
          job = "";
          notice = `Download ${data.status}. See Downloads for details.`;
        }
      } else return;
      render();
    },
    { signal },
  );

  return () => {
    const modelId = /^\/models\/(\d+)(?:\/|$)/.exec(location.pathname)?.[1];
    const nextScope = modelId
      ? modelId + "/" + (new URLSearchParams(location.search).get("modelVersionId") ?? "")
      : "";
    if (scope !== nextScope) {
      reset();
      scope = nextScope;
    }
    if (!scope) {
      document.querySelectorAll(".md-civitai-tick").forEach((input) => input.remove());
      return;
    }
    const viewports = document.querySelectorAll(
      '#gallery :is(.relative.flex-1.overflow-hidden, [data-images-card="true"] > .relative.flex-1)',
    );
    for (const viewport of viewports) {
      const card = read(viewport);
      const existing = new Set(viewport.querySelectorAll<HTMLInputElement>(".md-civitai-tick"));
      if (card) {
        // A carousel can mount a separate action column for each slide.
        const columns = viewport.querySelectorAll(".absolute.right-2.top-2.flex-col");
        for (const parent of columns.length ? columns : [viewport]) {
          let input = parent.querySelector<HTMLInputElement>(":scope > .md-civitai-tick");
          if (!input) {
            input = document.createElement("input");
            input.type = "checkbox";
            input.className = "md-civitai-tick";
            input.toggleAttribute("data-overlay", parent === viewport);
            input.onclick = (event) => event.stopPropagation();
            const checkbox = input;
            input.onchange = () => void toggle(checkbox, viewport);
          }
          const more = parent.querySelector(
            ':scope > button[data-activity="search:more-like-this"]',
          );
          if (more && more.nextElementSibling !== input) more.after(input);
          else if (!input.isConnected) parent.append(input);
          existing.delete(input);
          input.dataset["key"] = card.key;
          input.title = `Select ${card.key} for download (${card.state.expectedCount} files)`;
          input.setAttribute("aria-label", input.title);
          input.checked = selected.has(card.key);
          input.disabled = !!job;
        }
      }
      for (const unused of existing) unused.remove();
    }
    if (job && Date.now() - lastPoll >= 5000) {
      lastPoll = Date.now();
      window.postMessage({ type: "MD_JOB_STATUS", jobId: job }, "*");
    }
  };
}
