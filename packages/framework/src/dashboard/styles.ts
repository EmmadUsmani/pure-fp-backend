/** The dashboard's whole stylesheet: inline, no external fonts or files, light and dark. */
export const styles = `
:root { color-scheme: light dark; --bg: #f6f7f9; --panel: #fff; --text: #1b1f24; --muted: #667085; --line: #dfe3e8; --accent: #2457c5;
  --ok: #17794a; --ok-bg: #e3f4ea; --err: #b42318; --err-bg: #fde8e6; --warn: #8a5a00; --warn-bg: #fdf0d3; --info: #2457c5; --info-bg: #e5edfb; --idle: #475467; --idle-bg: #eceff3; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #11151a; --panel: #1a2027; --text: #e6e9ee; --muted: #98a2b3; --line: #2c3540; --accent: #7aa2f7;
    --ok: #5fd39a; --ok-bg: #12301f; --err: #ff8f85; --err-bg: #3b1714; --warn: #f4c66a; --warn-bg: #36290c; --info: #7aa2f7; --info-bg: #17243f; --idle: #aab4c3; --idle-bg: #262e38; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 64px; }
a { color: var(--accent); }
code, pre, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
h1 { font-size: 22px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 0 0 10px; }
.sub { color: var(--muted); margin: 0 0 20px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; margin: 0 0 18px; }
.panel.failed { border-color: var(--err); }
.panel.failed h2 { color: var(--err); }
.chip { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; text-decoration: none; white-space: nowrap; }
.s-running { color: var(--info); background: var(--info-bg); }
.s-waiting { color: var(--warn); background: var(--warn-bg); }
.s-completed, .o-ok { color: var(--ok); background: var(--ok-bg); }
.s-failed, .o-err, .chip[class*=" k-"] { color: var(--err); background: var(--err-bg); }
.o-other { color: var(--idle); background: var(--idle-bg); }
.k-nonDeterminism { outline: 2px solid var(--err); margin-right: 4px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 14px; }
.chips a.chip { border: 1px solid var(--line); color: var(--text); background: var(--panel); }
.chips a.chip.active { border-color: var(--accent); color: var(--accent); }
form.filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; margin: 0 0 14px; }
form.filters label { display: grid; gap: 2px; font-size: 12px; color: var(--muted); }
input, select, button { font: inherit; color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
button { cursor: pointer; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; color: var(--muted); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
td.id { word-break: break-all; }
.muted { color: var(--muted); }
.pager { display: flex; gap: 16px; margin-top: 12px; }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 18px; margin: 0; }
dl.facts dt { color: var(--muted); }
dl.facts dd { margin: 0; word-break: break-word; }
.banner { border-radius: 6px; padding: 10px 12px; margin: 0 0 14px; }
.banner.err { color: var(--err); background: var(--err-bg); }
.banner.ok { color: var(--ok); background: var(--ok-bg); }
.banner.info { color: var(--info); background: var(--info-bg); }
.banner.warn { color: var(--warn); background: var(--warn-bg); }
.failure { padding: 8px 0; border-bottom: 1px solid var(--line); }
.failure:last-child { border-bottom: 0; }
.timeline { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--line); }
.timeline li { position: relative; padding: 0 0 14px 14px; }
.timeline li::before { content: ""; position: absolute; left: -22px; top: 6px; width: 10px; height: 10px; border-radius: 50%; background: var(--line); }
.timeline li.ok::before { background: var(--ok); }
.timeline li.err::before { background: var(--err); }
.step-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
.step-head .idx { color: var(--muted); }
details.value { margin: 4px 0 0; }
details.value summary { cursor: pointer; color: var(--muted); }
details.value pre { margin: 6px 0 0; padding: 8px 10px; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; overflow: auto; max-height: 360px; white-space: pre-wrap; word-break: break-word; }
.toolbar { display: flex; gap: 8px; margin: 0 0 10px; }
`
