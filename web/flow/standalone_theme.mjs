// Loaded only inside the standalone Flow shadow root.
export const theme = `
:host {
    --bg:var(--uc-bg,#202020); --panel:var(--uc-panel,#272727);
    --surface:var(--uc-surface,#353535); --line:var(--uc-border,#494949);
    --text:var(--uc-text,#eee); --muted:var(--uc-muted,#bbb);
    --pink:var(--uc-accent,#7aaafa); --lilac:var(--pink); --flow-accent:var(--pink);
    --selected:var(--uc-selected,var(--surface)); --radius:var(--uc-radius,4px);
    background:var(--bg); color:var(--text); border-radius:0;
}
.workspace.vnccs-creator-container {
    --bg-primary:var(--panel); --bg-secondary:var(--surface); --bg-tertiary:var(--bg);
    --accent:var(--pink); --accent-hover:var(--pink); --accent-border:var(--line);
    --text-primary:var(--text); --text-secondary:var(--muted); --font-main:var(--uc-font);
    background:var(--bg); color:var(--text); font:13px/1.4 var(--uc-font);
}
.workspace { zoom:1 }
header,footer,.bar { background:var(--panel); padding:0 12px; gap:8px }
header { height:46px; grid-template-columns:minmax(112px,1fr) auto minmax(112px,1fr) }
.brand { gap:8px }
.brand svg { width:23px; height:23px }
.brand stop { stop-color:var(--pink) }
.brand div { display:flex; gap:5px; align-items:baseline }
.brand small,.brand b { font-size:14px; letter-spacing:0; color:var(--text); font-weight:600 }
.activity { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:right; color:var(--muted); font-size:12px }
.activity:empty { display:none }
nav { gap:2px; min-width:0 }
nav button { color:var(--muted); font-size:13px; gap:6px; padding:0 10px }
nav button.on { background:var(--selected); color:var(--text) }
nav button.on:after { height:2px }
main,main.upload,main.final { gap:8px; padding:8px; grid-template-columns:minmax(0,1fr) minmax(360px,clamp(440px,54%,980px)) }
main:has(.board),main:has(.layer-plan) { grid-template-columns:minmax(0,2fr) minmax(0,3fr) }
main.upload,main.final { grid-template-columns:minmax(0,1fr) clamp(340px,32%,560px) }
.panel { min-width:0; border-color:var(--line); border-radius:var(--radius) }
.bar { height:39px }
h2,h3 { font-size:14px; letter-spacing:normal }
.meta,.info,.block { color:var(--muted); font-size:12px }
.info.error { color:var(--uc-danger,#ed7272) }
#stage { background:radial-gradient(circle,color-mix(in srgb,var(--text) 10%,transparent) 1px,transparent 1px) 50% 50%/18px 18px var(--bg) }
.wrap,.board { gap:10px; padding:12px }
button,input,select,textarea,.sample,.analysis-group,.prompts,.sub,.tile,.parent .tile,
.workspace .vnccs-creator-col,.workspace .vnccs-creator-model-card,.presets {
    background:var(--surface); border-color:var(--line); color:var(--text); border-radius:var(--radius);
    box-shadow:none; font-family:var(--uc-font);
}
button { height:32px; padding:0 11px; font-weight:500 }
nav button,.tools button,.eye { background:transparent; border-radius:0; border-color:transparent }
nav button { height:100% }
.tools button,.eye { padding:0 6px }
button:enabled:hover,.tile:hover,.plain:hover,nav button:hover,summary:hover,.sub:hover {
    background:var(--uc-hover,var(--surface)); color:var(--text); border-color:var(--pink);
}
.primary,.primary:hover,.workspace .vnccs-creator-character-wizard-btn {
    background:var(--primary-background,var(--pink)); color:var(--primary-fg,#fff); box-shadow:none;
    font-size:13px; font-weight:600; padding:0 14px;
}
.primary:enabled:hover { background:var(--primary-background-hover,var(--pink)); color:var(--primary-fg,#fff) }
.chosen,.workspace .is-active,.workspace .is-selected,.ming-models.fallback .is-selected {
    background:var(--selected); color:var(--text); border-color:var(--pink); box-shadow:none;
}
.check,.parent .check { background-color:var(--bg);
    background-image:repeating-conic-gradient(color-mix(in srgb,var(--text) 6%,transparent) 0 25%,transparent 0 50%);
    background-size:16px 16px;
}
.analysis-group.active .art:after { box-shadow:0 0 8px var(--pink) }
#stage > .mcp-preview { position:absolute; inset:0; display:grid; place-items:center }
.mcp-preview img { position:absolute; width:96%; height:94%; object-fit:contain; pointer-events:none }
.mcp-preview button { position:absolute; bottom:5px; max-width:95%; height:28px }
.mcp-preview span { overflow:hidden; text-overflow:ellipsis }
.attributes .vnccs-creator-segmented-btn { min-height:30px }
.fallback .vnccs-creator-slider-container { align-items:center }
.ming-models.fallback .vnccs-creator-model-card { border-radius:var(--radius) }
.ming-models.fallback .ok { color:var(--uc-good,#00d68f) }
.bar h2 { min-width:0; line-height:1.15 }
.bar .tools { flex:none }
.sep { background:var(--line) }
#content,.attributes,.creator-controls { scrollbar-width:thin; scrollbar-color:var(--line) transparent }

.wrap>.row,.actions { flex-wrap:wrap; gap:8px }
.pose-layout>.row:first-child { flex-wrap:nowrap }
.wrap>.row>.block { min-width:min(128px,100%) }
.creator-layout,.creator-layout>* { gap:10px }
.creator-layout .row { flex-wrap:wrap }
.creator-layout .row>.block { min-width:min(100%,105px) }
.workspace .vnccs-creator-col { padding:12px; background:var(--panel) }
.workspace .vnccs-creator-label,.workspace .vnccs-creator-resolution-value { color:var(--muted) }
.workspace .vnccs-creator-model-card-name { overflow-wrap:anywhere }
.creator-layout .vnccs-creator-tab,.workspace .vnccs-creator-segmented-btn { font-size:12px; letter-spacing:normal }
.prompts { padding-left:36px; background:var(--panel) }
.prompt { padding:9px 0 9px 3px }
footer { min-height:48px; height:auto; padding-block:7px; position:relative }
.actions { max-width:100%; justify-content:flex-end }
.actions button { height:32px }
.actions .primary { min-width:0 }
#progress { top:0; bottom:auto }
@container (min-width:1600px) {
    .board:not(.flat) { grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr)) }
    .column>.tile { height:clamp(140px,17cqh,280px) }
    .column>.parent .tile { height:clamp(165px,21cqh,330px) }
    .column>.parent .name { font-size:14px }
    .flat .parent .tile { height:100% }
    .wrap.layer-plan { grid-template-columns:minmax(0,1fr) }
    .prompts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:40px }
    .prompt:nth-child(2) { border:0 }
}
@container (max-width:1050px) {
    header { grid-template-columns:auto minmax(0,1fr) auto }
    nav { justify-content:center }
    nav button { padding:0 6px }
    .brand small { display:none }
    .activity { max-width:100px }
    .bar { padding:0 8px; gap:4px }
    .tools .sep { margin:0 2px }
    main:has(.creator-layout) { grid-template-columns:minmax(0,1fr) minmax(0,2fr) }
    .creator-layout { gap:6px }
    .wrap { padding:8px }
}
@container (max-width:890px) {
    header { grid-template-columns:1fr auto; grid-template-rows:30px 36px; height:68px; gap:0 }
    .activity { grid-area:1/2; max-width:50cqw }
    nav { grid-area:2/1/3/-1; justify-content:space-between }
    nav button { flex:1; padding:0 3px; font-size:12px }
    .wrap>.row button { padding:0 8px }
    .wrap:has(.creator-layout) { height:auto; grid-template-rows:auto auto }
    .creator-layout { grid-template-columns:minmax(0,1fr) }
    .creator-controls,.creator-layout .attributes { overflow:visible }
    footer { flex-wrap:wrap; gap:4px }
    .info { flex:1 1 140px }
    .actions { margin-left:auto; gap:5px }
}
@container (max-width:720px) {
    nav button { flex-direction:column; font-size:11px; gap:1px; padding:0 1px }
    nav svg { width:15px; height:15px }
    header { grid-template-rows:29px 42px; height:72px; padding:0 6px }
    main,main.upload,main.final,main:has(.board),main:has(.layer-plan),main:has(.creator-layout) {
        grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(110px,37%) minmax(0,1fr); gap:5px; padding:5px;
    }
    .bar { height:34px }
    .meta { max-width:42% }
    .row { flex-wrap:wrap }
    .row button,.actions button { gap:4px; font-size:12px; padding:0 7px }
    .wrap>.row button { flex:1 1 auto }
    .info { flex-basis:100%; font-size:11px }
    .actions { width:100% }
    .actions button { flex:1 1 auto }
    footer { padding:5px 7px }
    .board:not(.flat) { grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr)) }
    .column .parent { position:static }
    .analysis-group { grid-template-columns:64px minmax(0,1fr); gap:8px; padding:8px }
    .analysis-group .art { height:64px }
}
@container (max-width:440px) {
    nav button { font-size:0; gap:0 }
    nav svg { width:18px; height:18px }
    .actions button svg,.wrap>.row>button svg { display:none }
    .meta { display:none }
    .actions button { white-space:normal; height:auto; min-height:32px; min-width:0; overflow-wrap:anywhere }
    .sub { padding-left:20px }
    .board.flat { grid-template-columns:repeat(auto-fit,minmax(min(100%,122px),1fr)); height:auto; grid-auto-rows:164px }
}
@container (max-height:500px) {
    header { display:flex; height:38px; padding:0 4px }
    .brand { display:none }
    .activity { max-width:23%; font-size:11px }
    nav { flex:1; gap:0; justify-content:center }
    nav button { padding:0 2px; flex:1 }
    main,main.upload,main.final,main:has(.board),main:has(.layer-plan),main:has(.creator-layout) {
        grid-template-columns:minmax(0,36fr) minmax(0,64fr); grid-template-rows:minmax(0,1fr);
    }
    .bar { height:32px }
    #left .bar h2 { display:none }
    .tools { margin:auto }
    footer { min-height:38px; padding-block:3px }
    .info { flex-basis:90px }
    .actions { width:auto }
    .meta { display:none }
    .column .parent { position:static }
}
@container (max-height:500px) and (max-width:810px) {
    nav button { font-size:0; gap:0 }
    nav svg { width:18px; height:18px }
}
@container (max-width:950px) {
    #left .bar { padding-inline:4px }
    .tools button { padding-inline:3px }
    .tools output { min-width:35px }
    #title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block }
    #title svg { display:none }
}
@container (max-width:580px) and (max-height:500px) {
    main,main.upload,main.final,main:has(.board),main:has(.layer-plan),main:has(.creator-layout) {
        grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(74px,34%) minmax(0,1fr);
    }
    #left .bar { height:26px }
    .actions { width:100% }
    .activity { max-width:30% }
}
`;
