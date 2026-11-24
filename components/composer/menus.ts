import type { MenuItem } from "./ContextMenu";
import { barTicks, beatTicks, gridTicks, type Clip, type Track } from "./model";
import type { Store } from "./store";

/** Right-click items for an audio track's clips: cut, chop into pieces (optionally spread over new tracks), copy / move to other tracks. */
export function audioClipMenu(store: Store, t: Track, hit: Clip | null, tick: number, head: number): MenuItem[] {
  const p = store.project;
  const sel = () => new Set(store.clipSel);
  const steps: [string, number][] = [
    ["every bar", barTicks(p)],
    ["every beat", beatTicks(p)],
    ["every grid step", gridTicks(p, store.gridDiv)],
  ];
  const chop = (step: number, spread: number) => {
    const n = store.chopClips(t, sel(), step, spread);
    store.toast(spread > 1 ? `Chopped into ${n} pieces over ${spread} tracks` : `Chopped into ${n} pieces`, 2200);
  };
  const same = p.tracks.filter((x) => x.id !== t.id);
  const has = store.clipSel.size > 0 && !!hit;
  return [
    { label: "Split at playhead", hint: "S", onClick: () => store.splitAt(head, t) },
    { label: "Split here", disabled: !hit, onClick: () => hit && store.splitAt(tick, t) },
    { sep: true },
    { label: "Chop selection", disabled: !has, sub: steps.map(([l, s]) => ({ label: l[0].toUpperCase() + l.slice(1), onClick: () => chop(s, 1) })) },
    {
      label: "Chop and spread over new tracks",
      disabled: !has,
      sub: steps.flatMap(([l, s]) => [2, 3, 4].map((n) => ({ label: `${l[0].toUpperCase() + l.slice(1)}, alternating over ${n} tracks`, onClick: () => chop(s, n) }))),
    },
    { sep: true },
    { label: "Duplicate", hint: "Ctrl+D", disabled: !has, onClick: () => store.duplicateClips(sel(), t) },
    { label: "Delete", hint: "Del", danger: true, disabled: !has, onClick: () => store.deleteClips(sel(), t) },
    { sep: true },
    { label: "Move to new track", disabled: !has, onClick: () => store.sendClips(t, sel(), null, true) },
    { label: "Copy to new track", disabled: !has, onClick: () => store.sendClips(t, sel(), null, false) },
    ...(same.length ? [{ label: "Move to track", disabled: !has, sub: same.map((x) => ({ label: x.name, onClick: () => store.sendClips(t, sel(), x.id, true) })) } as MenuItem] : []),
    ...(same.length ? [{ label: "Copy to track", disabled: !has, sub: same.map((x) => ({ label: x.name, onClick: () => store.sendClips(t, sel(), x.id, false) })) } as MenuItem] : []),
  ];
}

/** Right-click items for a MIDI item. */
export function midiItemMenu(store: Store, head: number): MenuItem[] {
  const t = store.track;
  const ids = () => new Set(store.itemSel);
  const first = (t.items ?? []).find((i) => store.itemSel.has(i.id));
  return [
    { label: "Item properties…", hint: "F2", onClick: () => store.itemPanel?.() },
    { label: "Open in piano roll", hint: "Shift+E", onClick: () => store.openRoll?.() },
    { sep: true },
    { label: "Split at playhead", hint: "S", onClick: () => store.splitItems(head) },
    { label: "Duplicate", hint: "Ctrl+D", onClick: () => store.duplicateItems(ids()) },
    { label: "Merge items", disabled: store.focusItems(t).length < 2, onClick: () => store.mergeItems(ids()) },
    { label: "Loop source", on: first ? first.loop !== false : undefined, onClick: () => store.patchItems(ids(), { loop: first ? first.loop === false : false }) },
    { label: "Auto length (follow notes)", on: !!first?.fit, onClick: () => store.patchItems(ids(), { fit: !first?.fit }) },
    { label: "Trim length to notes", onClick: () => store.trimToContent(ids()) },
    { label: "Bake repeats into notes", onClick: () => store.bakeLoops(ids()) },
    { sep: true },
    { label: "Delete", hint: "Del", danger: true, onClick: () => store.deleteItems(ids()) },
  ];
}
