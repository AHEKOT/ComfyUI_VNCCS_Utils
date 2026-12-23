// Loaded only inside the standalone Flow shadow root.
export const theme = `
:host {
    --bg:var(--uc-bg,#202020); --panel:var(--uc-panel,#272727);
    --surface:var(--uc-surface,#353535); --line:var(--uc-border,#494949);
    --text:var(--uc-text,#eee); --muted:var(--uc-muted,#bbb);
    --pink:var(--uc-accent,#7aaafa); --lilac:var(--pink); --flow-accent:var(--pink);
    --flow-selected:var(--uc-selected,var(--surface)); --radius:var(--uc-radius,4px);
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
header { display:grid; height:42px; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) }
nav { grid-column:2 }
.activity { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:right; color:var(--muted); font-size:12px }
.activity:empty { display:none }
nav { gap:2px; min-width:0 }
nav button { color:var(--muted); font-size:13px; gap:6px; padding:0 10px }
nav button.on { background:var(--flow-selected); color:var(--text) }
nav button.on:after { height:2px }
main {
    --preview-width:clamp(245px,calc((100cqh - 148px) * .66),35%);
    gap:8px; padding:8px;
}
.panel { min-width:0; border-color:var(--line); border-radius:var(--radius) }
.bar { height:39px }
h2,h3 { font-size:14px; letter-spacing:normal }
.meta,.info,.block { color:var(--muted); font-size:12px }
.info.error { color:var(--uc-danger,#ed7272) }
#stage { background:radial-gradient(circle,color-mix(in srgb,var(--text) 10%,transparent) 1px,transparent 1px) 50% 50%/18px 18px var(--bg) }
.wrap,.board { gap:10px; padding:12px }
button,input,select,textarea,.analysis-group,.prompts,.sub,.tile,.parent .tile,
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
    background:var(--flow-selected); color:var(--text); border-color:var(--pink); box-shadow:none;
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
.ming-models.fallback .vnccs-creator-model-card { border-radius:var(--radius) }
.ming-models.fallback .ok { color:var(--uc-good,#00d68f) }
.bar h2 { min-width:0; line-height:1.15 }
.bar .tools { flex:none }
.sep { background:var(--line) }
#content,.attributes,.creator-controls { scrollbar-width:thin; scrollbar-color:var(--line) transparent }

.wrap>.row,.actions { flex-wrap:wrap; gap:8px }
.wrap>.row>.block { min-width:min(128px,100%) }
.creator-layout,.creator-layout>* { gap:10px }
.creator-layout .row { flex-wrap:wrap }
.creator-layout .row>.block { min-width:min(100%,105px) }
.workspace .vnccs-creator-col { padding:12px; background:var(--panel) }
#content .vnccs-creator-col::before {
    background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--uc-accent) 50%,transparent),transparent);
}
.workspace .vnccs-creator-label,.workspace .vnccs-creator-resolution-value { color:var(--muted) }
.workspace .vnccs-creator-model-card-name { overflow-wrap:anywhere }
/* Creator injects its own theme. Keep its controls and interactions but use the
   same flat surfaces, typography and selected state as standalone UniCanvas. */
#content .creator-layout :is(.vnccs-creator-section-title,.vnccs-creator-label,.vnccs-creator-resolution-value) {
    font:500 12px/1.4 var(--uc-font); text-transform:none; letter-spacing:normal;
    color:var(--muted); padding:0; margin:0; text-shadow:none;
}
#content .creator-layout .vnccs-creator-section-title {
    font-size:14px; font-weight:600; color:var(--text);
}
#content .creator-layout :is(.vnccs-creator-section-title,.vnccs-creator-segmented-field,
    .vnccs-creator-tab-row,.vnccs-creator-tab,.vnccs-creator-segmented-btn,.vnccs-creator-character-wizard-btn)::before,
#content .creator-layout :is(.vnccs-creator-section-title,.vnccs-creator-segmented-field,
    .vnccs-creator-tab-row,.vnccs-creator-tab,.vnccs-creator-segmented-btn,.vnccs-creator-character-wizard-btn)::after {
    content:none;
}
#content .creator-layout :is(.vnccs-creator-segmented-field,.vnccs-creator-tab-row) {
    display:grid; grid-template-columns:repeat(var(--segments,3),minmax(0,1fr)); gap:6px;
    background:none; padding:0; height:auto; border:0; box-shadow:none; border-radius:0;
}
#content .creator-layout :is(.vnccs-creator-field,.vnccs-creator-gen-param-field) {
    display:grid; gap:5px; min-width:0;
}
#content .creator-layout :is(.vnccs-creator-tab,.vnccs-creator-segmented-btn,.vnccs-creator-trait-add,
    .vnccs-common-ui-select-trigger,.vnccs-creator-slider-container,.vnccs-creator-gen-param-input,
    .vnccs-clothes-textarea,.vnccs-style-summary) {
    background:var(--surface); border:1px solid var(--line); border-radius:var(--radius);
    color:var(--text); font:400 12px/1.35 var(--uc-font); text-transform:none; letter-spacing:normal;
    box-shadow:none; text-shadow:none;
}
#content .creator-layout :is(.vnccs-creator-tab,.vnccs-creator-segmented-btn) {
    min-width:0; min-height:30px; height:auto; padding:4px; white-space:normal;
}
#content .creator-layout :is(.vnccs-creator-tab,.vnccs-creator-segmented-btn,.vnccs-creator-trait-add,
    .vnccs-common-ui-select-trigger,.vnccs-style-summary):enabled:hover {
    background:var(--uc-hover,var(--surface)); color:var(--text);
}
#content .creator-layout :is(.vnccs-creator-tab,.vnccs-creator-segmented-btn,.vnccs-creator-model-card):is(.is-active,.is-selected) {
    background:var(--flow-selected); color:var(--text); border-color:var(--pink); box-shadow:none;
}
#content .vnccs-creator-character-wizard-btn {
    min-height:32px; height:32px; margin:0; border:0; border-radius:var(--radius);
    font:600 12px var(--uc-font); text-transform:none; letter-spacing:normal;
    background:var(--primary-background,var(--pink)); color:var(--primary-fg,#fff); box-shadow:none;
}
#content .vnccs-creator-character-wizard-btn:hover { background:var(--primary-background-hover,var(--pink)) }
#content .creator-layout .vnccs-creator-slider-container { display:flex; align-items:center; gap:6px; padding:0 6px }
#content .creator-layout .vnccs-creator-slider-val { width:46px; background:none; border:0; box-shadow:none; color:var(--text) }
#content .creator-layout .vnccs-creator-framing-age-row {
    display:grid; align-items:end; grid-template-columns:minmax(0,1fr) minmax(0,1.5fr); gap:8px;
}
#content .creator-layout :is(.vnccs-creator-gen-param-input,.vnccs-common-ui-select-trigger:not(.vnccs-creator-model-card),select) {
    height:34px; padding:0 8px; font-size:12px;
}
#content .creator-layout .vnccs-creator-gen-param-grid { gap:10px }
#content .creator-layout .vnccs-creator-trait-row { border-color:var(--line) }
#content .vnccs-creator-trait-token {
    background:color-mix(in srgb,var(--uc-accent) 14%,var(--panel));
    border-color:color-mix(in srgb,var(--uc-accent) 45%,var(--line));
}
#content .vnccs-creator-trait-token:is(:hover,:focus-within) { border-color:var(--uc-accent) }
.workspace .vnccs-creator-input:focus,
#content .creator-layout :is(.vnccs-creator-gen-param-input,.vnccs-clothes-textarea):focus {
    background:color-mix(in srgb,var(--uc-accent) 6%,var(--panel));
    border-color:var(--uc-accent);
    box-shadow:0 0 0 3px color-mix(in srgb,var(--uc-accent) 12%,transparent);
}
.workspace .vnccs-style-placeholder { background:var(--bg) }
#content .creator-layout .vnccs-creator-model-card-name { font-weight:600 }
#content .creator-layout input[type=range] { accent-color:var(--pink) }
@container (max-width:440px) {
    #content .creator-layout .vnccs-creator-framing-age-row { grid-template-columns:minmax(0,1fr) }
}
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
    nav { justify-content:center }
    nav button { padding:0 6px }
    .activity { max-width:100px }
    .bar { padding:0 8px; gap:4px }
    .tools .sep { margin:0 2px }
    .creator-layout { gap:6px }
    .wrap { padding:8px }
}
@container (max-width:890px) {
    header { display:flex; padding:0 6px }
    .activity { max-width:23%; font-size:11px }
    nav { flex:1; justify-content:space-between }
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
    main {
        grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(110px,37%) minmax(0,1fr); gap:5px; padding:5px;
    }
    .bar { height:34px }
    .meta { max-width:42% }
    .row { flex-wrap:wrap }
    .row button,.actions button { gap:4px; font-size:12px; padding:0 7px }
    .wrap>.row button { flex:1 1 auto }
    .info { flex-basis:100%; font-size:11px }
    .info:empty { display:none }
    .actions { width:100% }
    .actions button { flex:1 1 auto }
    footer { padding:5px 7px }
    .board:not(.flat) { grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr)) }
    .column .parent { position:static }
    .analysis-group { grid-template-columns:64px minmax(0,1fr); gap:8px; padding:8px }
    .analysis-group .art { height:64px }
}
@container (max-width:560px) {
    nav button { font-size:0; gap:0 }
    nav svg { width:18px; height:18px }
}
@container (max-width:440px) {
    .actions button svg,.wrap>.row>button svg { display:none }
    .meta { display:none }
    .actions button { white-space:normal; height:auto; min-height:32px; min-width:0; overflow-wrap:anywhere }
    .sub { padding-left:20px }
    .board.flat { grid-template-columns:repeat(auto-fit,minmax(min(100%,122px),1fr)); height:auto; grid-auto-rows:164px }
}
@container (max-height:500px) {
    header { display:flex; height:38px; padding:0 4px }
    .activity { max-width:23%; font-size:11px }
    nav { flex:1; gap:0; justify-content:center }
    nav button { padding:0 2px; flex:1 }
    main {
        grid-template-columns:max(155px,calc((100cqh - 126px) * .66)) minmax(0,1fr); grid-template-rows:minmax(0,1fr);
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
@container (max-width:950px) or (max-height:640px) {
    #left .bar { padding-inline:4px }
    .tools button { padding-inline:3px }
    .tools output { min-width:35px }
    #title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block }
    #title svg { display:none }
}
@container (max-width:580px) and (max-height:500px) {
    main {
        grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(74px,34%) minmax(0,1fr);
    }
    #left .bar { height:26px }
    .actions { width:100% }
    .activity { max-width:30% }
}
`;
