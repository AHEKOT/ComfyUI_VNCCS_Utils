const paths={
user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-2q0-5 8-5t8 5v2',
pose:'M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M12 7v6L8 22M12 13l4 9M4 13l6-5h4l6 5',
portrait:'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5 M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M7 18q0-4 5-4t5 4',
head:'M5 7Q6 3 12 3t7 4v6q-2 8-7 8t-7-8ZM9 11v1m6-1v1m-5 4q2 2 4 0M5 10q5-1 7-5 3 4 7 5',
body:'M8 3Q12 8 16 3l6 4-3 5-3-2v11H8V10l-3 2-3-5Z',
detail:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
layers:'m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
eye:'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
off:'M2 2l20 20M5 7q-2 2-3 5 7 10 15 6M9 5q7-3 13 7l-2 3M9 9a4 4 0 0 0 6 6',
plus:'M5 12h14M12 5v14',minus:'M5 12h14',fit:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
next:'M4 12h16m-6-6 6 6-6 6',redo:'M3 11a9 9 0 1 1 2 7M3 4v7h7',edit:'M4 20l5-1L21 7l-4-4L5 15ZM14 6l4 4',save:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',stop:'M6 6h12v12H6z',
spark:'M10 4Q9 12 2 13q7 1 8 9 1-8 8-9-7-1-8-9ZM19 2v6m-3-3h6',
chev:'M9 5l7 7-7 7',upload:'M12 16V3M7 8l5-5 5 5M4 15v6h16v-6',
};
export const icon=k=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[k]+'"/></svg>';

export const layout = `<style>
*{box-sizing:border-box}
:host{color-scheme:dark;--bg:#0a0a0f;--panel:#15131f;--surface:#211e2e;--line:#ffffff15;--pink:#ff8fa3;--lilac:#b8a9e8;--muted:#a6a3b8;--text:#e8e8f0;--flow-accent:linear-gradient(115deg,#ff93a7,#c3a9ec);font:14px 'Sora',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:var(--bg);color:var(--text)}

.workspace{zoom:var(--vnccs-uc-ui-scale,1);container-type:size;position:relative;margin:0;display:flex;flex-direction:column;height:100%;min-height:0}
h1,h2,h3,p{margin:0}
button,select,textarea,input{font:inherit;color:inherit;border-radius:8px;background:var(--surface);border:1px solid var(--line);min-width:0}

button{display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;white-space:nowrap;font-size:13px;font-weight:550;padding:0 15px;height:37px;transition:background .16s,border-color .16s,color .16s}

button:hover{background:#332c41;border-color:#ff8fa371}
button:focus-visible,select:focus-visible,textarea:focus-visible,input:focus-visible{outline:2px solid var(--pink);outline-offset:1px}
button:disabled{opacity:.5;cursor:default}

svg{width:18px;height:18px;vertical-align:middle;flex:none}
.plain{background:none;border-color:transparent;padding:0 7px;color:var(--muted)}
.plain:hover{color:white;background:#ffffff0e;border-color:transparent}

.primary{background:var(--flow-accent);color:#1a0f1d;border:0;height:41px;font-weight:700;padding:0 22px;font-size:14px}
.primary:hover{background:var(--flow-accent);filter:brightness(1.09)}

header,footer,.bar,.brand,.info,.actions,.meta,.tools,.row{display:flex;align-items:center}
header,footer{padding:0 24px;flex:none;gap:20px;background:#12101a}
header{height:62px;border-bottom:1px solid var(--line);display:grid;grid-template-columns:1fr auto 1fr}

.brand{gap:11px}
.brand svg{width:38px;height:38px}
.brand b{display:block;font-size:19px;letter-spacing:-.55px}
.brand small{font-size:10px;font-weight:750;letter-spacing:2.1px;color:var(--pink)}

nav{display:flex;align-items:stretch;align-self:stretch;gap:13px}
nav button{padding:0 9px;height:100%;position:relative;background:none;color:#aaa6ba;border:0;border-radius:0;gap:7px;font-size:13px}
nav button:hover{background:#ffffff06;color:white}

nav button.on{color:var(--pink);background:linear-gradient(transparent,#ff8fa310)}
nav button.on:after{content:'';position:absolute;bottom:0;left:2px;right:2px;height:3px;background:var(--flow-accent);border-radius:4px}

main{display:grid;grid-template-columns:minmax(0,36.8fr) minmax(0,63.2fr);gap:14px;padding:16px;min-height:0;flex:1}

.panel{background:var(--panel);border-radius:13px;overflow:hidden;border:1px solid #ffbac626;display:flex;flex-direction:column;min-height:0}

.bar{height:50px;flex:none;border-bottom:1px solid var(--line);gap:12px;padding:0 19px;justify-content:space-between}

h2,h3{display:flex;gap:9px;align-items:center}
h2{font-size:16px;letter-spacing:-.2px;font-weight:650}
h2 svg,h3 svg{color:var(--pink)}
h3{font-weight:600;font-size:14px}
.meta,.info{gap:9px;color:var(--muted);font-size:13px}

.tools{gap:1px}
.tools button{height:31px}
.tools output{min-width:44px;text-align:center;font-size:12px;font-variant-numeric:tabular-nums}
.sep{width:1px;height:16px;background:#ffffff21;margin:0 7px}

#stage{position:relative;display:grid;place-items:center;overflow:hidden;flex:1;touch-action:none;cursor:grab;background-color:#12111b;background-image:radial-gradient(ellipse at 50% 44%,#6e5b922c,transparent 74%),radial-gradient(#ffffff15 .9px,transparent .95px);background-size:100% 100%,18px 18px}

#stage:active{cursor:grabbing}
#view{width:96%;height:94%;display:grid;place-items:center;position:absolute;filter:drop-shadow(0 7px 12px #0003);pointer-events:none}

#content{flex:1;min-height:0;overflow:auto;scrollbar-color:#464056 transparent;scrollbar-width:thin}

.tile{display:flex;position:relative;flex-direction:column;min-height:0;overflow:hidden;border-radius:9px;align-items:stretch;justify-content:center;text-align:center;border:1px solid #ffffff13;background:#1d1a29;padding:0;height:auto;gap:0;font-weight:500;font-size:12px;color:#d4d0e1;transition:background .2s,opacity .25s,border-color .2s}

.check{background-color:#242130;background-image:repeating-conic-gradient(#ffffff06 0 25%,transparent 0 50%);background-size:16px 16px}

.tile .art{display:grid;place-items:center;flex:1;min-height:0;position:relative}

.art img{width:90%;height:87%;object-fit:contain;position:absolute;filter:drop-shadow(0 2px 2px #0003);transition:transform .2s}

.tile .name{display:block;height:27px;font-size:12px;line-height:26px;padding:0 4px}

.parent .tile{background:#292438;color:#faf7ff;border-color:#ffffff20}
.parent .name{font-weight:600;font-size:13px;height:31px}
.parent .check{background-color:#2b2739}

.tile:hover{border-color:#ff8fa38c;background:#3a2a3b;color:#ffc4d1}
.tile:hover img{transform:scale(1.04)}

footer{height:62px;border-top:1px solid var(--line);justify-content:space-between}
.actions{gap:10px}
.actions button{height:40px}
.actions .primary{min-width:155px}


.wrap{grid-template-columns:minmax(0,1fr);width:100%;padding:16px;display:grid;gap:13px}

p{font-size:13px;line-height:1.55;color:var(--muted)}

.row{gap:14px}
.block{display:grid;gap:7px;flex:1;font-size:12px;color:#c4bfd3;min-width:0}
.ming-models{position:relative;min-width:0}
.ming-models [role=button]{cursor:pointer}
.ming-models [role=button]:focus-visible{outline:2px solid var(--pink);outline-offset:-2px}
.ming-models .vnccs-creator-model-card-download{height:auto}
.ming-models .vnccs-creator-model-card-desc{overflow-wrap:anywhere}
.ming-models.fallback :is(.vnccs-creator-model-picker,.vnccs-creator-model-picker-group,.vnccs-creator-model-card){display:grid;gap:7px}
.ming-models.fallback .vnccs-creator-model-picker:not(.is-open) .vnccs-creator-model-picker-menu{display:none}
.ming-models.fallback .vnccs-creator-model-card{padding:10px}
.ming-models.fallback .vnccs-creator-model-card-download{width:100%;padding:7px}
.ming-models.fallback .vnccs-creator-model-card{background:var(--surface);border:1px solid var(--line);border-radius:10px}
.ming-models.fallback .is-selected{border-color:var(--pink);background:#ff8fa31f}
.ming-models.fallback .vnccs-creator-model-card-top{display:flex;align-items:center;gap:7px}
.ming-models.fallback .vnccs-creator-model-card-name{flex-grow:1;font-weight:700}
.ming-models.fallback .vnccs-creator-model-card-status,.ming-models.fallback .vnccs-creator-model-card-desc{font-size:11px;color:var(--muted)}
.ming-models.fallback .ok{color:#00d68f}
.ming-models.fallback .missing{color:var(--pink)}
select,input,textarea{padding:9px 11px;color:var(--text);width:100%;font-size:14px;background:#201e2d}
textarea{resize:none;line-height:1.45;min-height:67px}



.chosen{border-color:var(--pink);box-shadow:0 0 0 1px var(--pink) inset;color:var(--pink);background:#392637}

.sample{flex:1;position:relative;display:grid;place-items:center;overflow:hidden;min-height:190px;border:1px solid var(--line);border-radius:10px;height:100%}
.sample img{position:absolute;width:100%;height:95%;object-fit:contain}

.analysis-group{display:grid;grid-template-columns:104px minmax(0,1fr);align-items:center;gap:16px;padding:12px;border:1px solid var(--line);border-radius:10px;background:#1a1826;overflow-wrap:anywhere}
.analysis-group .art{position:relative;display:grid;place-items:center;overflow:hidden;height:104px;border-radius:7px}
.analysis-group p{margin-top:7px}
.analysis-group.active{border-color:var(--pink)}
.analysis-group.active p{color:var(--pink)}
.analysis-group.active .art:after{content:'';position:absolute;inset:0 0 auto;height:2px;background:var(--flow-accent);box-shadow:0 0 12px 3px #ff8fa388;animation:scan 1.6s ease-in-out infinite alternate}
@keyframes scan{to{top:100%}}
.prompts{margin:0;padding:0 14px 0 44px;border:1px solid var(--line);border-radius:10px;background:#1a1826}
.prompt{padding:12px 0 12px 5px}
.prompt+.prompt{border-top:1px solid var(--line)}
.prompt::marker{color:var(--pink);font-weight:600;font-variant-numeric:tabular-nums}
.prompt label{font-weight:600;font-size:14px;color:var(--text)}
.prompt textarea{font-weight:400;font-size:13px}

details{border-bottom:1px solid var(--line)}
summary{cursor:pointer;display:flex;align-items:center;list-style:none;gap:12px;font-weight:600;min-height:62px;padding:7px 16px}
summary::-webkit-details-marker{display:none}
summary:hover,.sub:hover{background:#ffffff06}
summary strong{font-weight:600}
summary small{color:var(--muted);font-weight:400}
details[open] summary>svg:first-child{transform:rotate(90deg)}
summary>svg:first-child{color:var(--muted);width:15px}
.thumb{height:46px;width:52px;object-fit:contain;border-radius:7px;padding:3px}
.eye{margin-left:auto;color:var(--pink)}
.hidden{opacity:.48}
.sub{display:flex;align-items:center;gap:12px;padding:5px 16px 5px 53px;font-size:13px;background:#100f19}
.sub img{height:39px}

@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}
}

@container (min-width:981px){main.final{grid-template-columns:minmax(0,1.5fr) minmax(370px,1fr)}
}


[hidden]{display:none!important}
:host{position:relative;container-type:size;display:block;width:100%;height:100%;overflow:hidden;border-radius:12px}
#view img{position:absolute;max-width:100%;max-height:100%;object-fit:contain}
#view>img{width:100%;height:100%}
#empty{max-width:80%;text-align:center}
.meta,.info,.name{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;min-width:0}
.info{display:block;line-height:1.5}
.info.error{color:var(--pink);white-space:normal;overflow:auto;max-height:56px}
.actions{flex:none}
#progress{position:absolute;left:0;right:0;bottom:60px;pointer-events:none;height:3px;background:var(--flow-accent);transform-origin:left;transition:transform .18s}
.row button{flex-shrink:0}
#content{position:relative;overscroll-behavior:contain}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr));gap:10px;padding:14px;min-height:100%}
.board.flat{grid-template-columns:repeat(var(--columns,1),minmax(0,1fr));grid-auto-rows:minmax(160px,1fr);height:100%}
.column{min-width:0;display:flex;flex-direction:column;gap:9px}
.column .tile{height:120px}
.column .parent{position:sticky;top:0;z-index:1;background:var(--panel);padding-bottom:10px;border-bottom:1px solid var(--line)}
.column .parent .tile{height:144px}
.flat .parent{position:static;padding:0;border:0;flex:1;min-height:0}
.flat .parent .tile{height:100%}
.column .parent .name{display:flex;align-items:center;justify-content:space-between}
.column .parent small{color:var(--lilac);padding:0 4px}
.column .parent .name span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.composite{position:absolute;overflow:hidden}
#view .composite img{object-fit:fill}
.thumb{flex-shrink:0}
summary strong,.sub span,.prompt label{overflow-wrap:anywhere}
@container (max-width:1190px){
 header,footer{padding:0 12px;gap:8px}nav{gap:2px}nav button{gap:5px;padding:0 7px}
 .bar{padding:0 12px}.wrap{padding:12px;gap:10px}.row{gap:8px}
}
main.upload{grid-template-columns:minmax(0,1fr) max(400px,26%)}
main.upload .wrap p{overflow-wrap:anywhere}
.pose-layout{height:100%;grid-template-rows:minmax(190px,1fr) repeat(4,auto);gap:18px}
.pose-layout>.row:first-child{min-height:0}
.sprites{display:grid;position:relative;grid-template-columns:repeat(auto-fill,minmax(142px,1fr));gap:12px}
.sprite{height:232px;border-width:2px;padding:6px}
.sprite img{width:100%;height:100%;object-fit:contain}
.sprite.chosen{border-color:var(--pink)}
.wrap:has(.creator-layout){height:100%;grid-template-rows:auto minmax(0,1fr)}
.creator-layout{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;position:relative;min-height:0}
.attributes,.generation,.clothes,.presets{display:flex;flex-direction:column;min-width:0;min-height:0;gap:10px;padding:16px;overflow:auto;overscroll-behavior:contain;background:var(--bg-secondary,#12121a);border:1px solid var(--accent-border,#ff8fa338);border-radius:14px}
.creator-controls{min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#464056 transparent}
.creator-controls .vnccs-creator-col{height:auto;overflow:visible}
.creator-controls .clothes{margin-top:14px}
.attributes .vnccs-creator-slider-container{height:34px}
.attributes>*,.generation>*{flex:none}
.fallback :is(.vnccs-creator-tab-row,.vnccs-creator-segmented-field,.vnccs-creator-slider-container){display:flex;gap:6px}
.fallback :is(.vnccs-creator-tab,.vnccs-creator-segmented-btn){flex:1}
.fallback button.is-active{border-color:var(--pink);color:var(--pink)}
.fallback .vnccs-creator-trait-row{display:grid;grid-template-columns:90px 1fr;align-items:center;margin:5px 0}
.fallback .row .block{min-width:0}
.creator-layout .vnccs-creator-trait-row[inert]{opacity:.4}
.creator-layout .vnccs-creator-trait-values button{height:auto;min-height:0}
.creator-layout .vnccs-creator-trait-add{padding:0}
.attributes .vnccs-creator-slider-val{padding:1px 2px}
.attributes input.vnccs-creator-slider{height:3px;margin:2px}
.attributes .vnccs-creator-segmented-btn{padding:0;height:auto}
.creator-layout .vnccs-creator-tab{padding:4px;white-space:normal;line-height:1.25;height:auto;min-height:38px}
.creator-layout .vnccs-creator-model-card{align-items:start;height:auto;text-align:left;width:100%}
.creator-layout .vnccs-creator-model-card .vnccs-common-ui-select-text{max-width:100%;font-weight:600}
.creator-layout .vnccs-creator-model-card.vnccs-common-ui-select-trigger:after{position:absolute;top:45%;right:15px}
.creator-layout .vnccs-creator-gen-param-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.creator-layout .vnccs-clothes-textarea{field-sizing:content;min-height:40px;resize:none}
.creator-layout .vnccs-creator-subsection{display:flex;flex-direction:column;gap:10px;min-width:0}
.creator-layout .vnccs-creator-subsection>*{flex:none;min-width:0}
.vnccs-creator-section-title,.presets h3{color:var(--pink);font-weight:600}
.attributes .vnccs-creator-character-wizard-btn{width:100%;min-height:40px;margin-bottom:8px;flex:0 0 auto}
.vnccs-creator-resolution-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.vnccs-creator-resolution-value{font:700 13px var(--font-mono,monospace);color:var(--accent-hover,#ffb6c8)}
input[type=range]{width:100%;margin:0;padding:0;height:22px;cursor:pointer;accent-color:var(--pink)}
@container (max-width:1190px){
 .creator-layout{gap:8px}
 .creator-layout .vnccs-creator-col{padding:10px}
 .creator-layout .vnccs-creator-tab{font-size:10px;letter-spacing:0}
}
.presets{position:absolute;inset:0;z-index:1}
.presets .row h3{margin-right:auto}
.preset-list{overflow:auto;overscroll-behavior:contain}
.preset-list h3{margin:12px 0}
.preset-list button{margin:3px}
.style-picker .vnccs-creator-label{margin-bottom:7px}
.style-picker .vnccs-style-summary,.vnccs-style-gallery .vnccs-style-card{height:auto;white-space:normal}
.vnccs-style-gallery .vnccs-style-toolbar input{width:auto}
.vnccs-style-gallery .vnccs-style-size-slider{width:180px}
</style>
<div class="workspace vnccs-creator-container"><header>
<div class="brand"><svg viewBox="0 0 40 40" fill="none"><defs><linearGradient id="g" x1="0" x2=".6" y1="0" y2="1"><stop stop-color="#ffb28e"/><stop offset=".47" stop-color="#ff90ae"/><stop offset="1" stop-color="#b299f3"/></linearGradient><g id="wing" fill="url(#g)"><path d="M18.9 19Q14 7 1 4Q1 22 18.9 22Z"/><path d="M18.9 24Q6 20 4 30L12 28 11 36Q17 34 18.9 24Z"/></g></defs><use href="#wing"/><use href="#wing" transform="translate(40 0) scale(-1 1)"/><path d="M15 5 Q20 9 20 17 Q20 9 25 5" stroke="#ffb3bb" stroke-width="1.4"/></svg><div><small>VNCCS</small><b>Flow</b></div></div>
<nav></nav>
</header>
<main><section id="left" class="panel"><div class="bar"><h2 id="title"></h2><div class="tools"></div></div><div id="stage"><p id="empty">Choose, upload or create a character.</p><div id="view"></div></div></section>
<section id="right" class="panel"><div class="bar" id="heading"></div><div id="content"></div></section></main>
<footer><div class="info" role="status"></div><div class="actions"></div></footer><div id="progress" hidden></div><slot name="wizard"></slot>
</div>`;
