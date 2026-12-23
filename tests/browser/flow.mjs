// Production DOM widget and renderer. All inference and storage endpoints use local fixtures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../e2e/package.json", import.meta.url))("playwright");
const root = fileURLToPath(new URL("../../web/", import.meta.url));
const creatorRoot = process.argv[4];
const output = resolve(process.argv[3] || "tests/e2e/evidence/flow");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"],
    ...(process.argv[2] ? { executablePath: process.argv[2] } : {}) });
const page = await browser.newPage({ viewport: { width: 1840, height: 1190 } });
page.setDefaultTimeout(5500);
const errors = [], snapshots = new Map(), draws = [], splits = [];
page.on("pageerror", e => { errors.push(String(e)); console.error(e); });
page.on("console", m => { if (m.type() === "error") console.error(m.text()); });
const html = `<!doctype html><style>
body{background:#202024;margin:15px}#host{border:2px solid #555;transform-origin:top left}
header{height:30px;color:white;background:#303036;padding-left:10px;line-height:30px}
#mount{height:calc(100% - 30px);padding:0 10px 10px;box-sizing:border-box;display:flex}#mount>div{flex:1;min-width:0}
</style><div id="host"><header>VNCCS Flow</header><div id="mount"></div></div>
<script type="module">
import "/web/vnccs_flow.js";
import { app } from "/scripts/app.js";
class Node {
    constructor(){this.id=17;this.widgets=[{name:'flow_state',value:'{}'}];}
    setSize(size){this.onResize(size);this.size=size;host.style.width=size[0]+'px';host.style.height=size[1]+'px'}
    addDOMWidget(name,type,el){mount.append(el);const w={name,type,element:el};this.widgets.push(w);return w}
}
app.extensions.find(e=>e.name==="VNCCS.Flow").beforeRegisterNodeDef(Node,{name:"VNCCS_Flow"});
window.node=new Node();node.onNodeCreated();window.studio=node.flowStudio;
window.sample=(name)=>{
 const c=document.createElement("canvas"); c.width=144;c.height=256;
 const ctx=c.getContext("2d");
 function rect(n,color,...args){if(!name||name===n||(name==="Fabric"&&n==="Jacket")||(name==="Fins"&&n.endsWith("fin"))){ctx.fillStyle=color;ctx.fillRect(...args)}}
 rect("Head","#fbb477",48,12,48,48);rect("Jacket","#933d81",43,60,58,100);
 rect("Left fin","#319888",16,60,25,80);rect("Right fin","#319888",103,60,25,80);
 if(["Left fin","Right fin","Fabric"].includes(name)){
    const crop=document.createElement("canvas"), fabric=name==="Fabric";
    crop.width=fabric?58:112;crop.height=fabric?100:80;
    crop.getContext("2d").drawImage(c,fabric?-43:-16,-60);
    return crop.toDataURL();
 }
 return c.toDataURL();
};
</script>`;
const profile = {cfg:1,steps:25,sampler_name:"euler",scheduler:"simple",target_size:1024};
const responses = {
    "qwen_vl_model_status":{ready:true},
    "character_wizard":{sex:"female",age:28,face:"freckles"},
    "clothes_wizard":{top:"Linen shirt",bottom:"Blue jeans",shoes:"Sneakers",head:"Hat",face:"Glasses"},
    "flow/profiles": {qi2:{...profile,diffusion_model_name:"qi2",clip_name:"clip",vae_name:"vae"},
        anima:{...profile,diffusion_model_name:"anima",clip_name:"clip",vae_name:"vae"},illustrious:{...profile,ckpt_name:"il"}},
    "cg-creator/characters": {characters:["Aurelia"]},
    "get_tags":{tags:{hair_color:[{group:"Hair color",tag:"red_hair",label:"Red hair"}]}}, "unicanvas/presets":{presets:[]},
    "unicanvas/assets":{samplers:["euler"],schedulers:["simple"],diffusion_models:["qi2","anima"],checkpoints:["il"],text_encoders:["clip"],vae_models:["vae"]},
    "character_styles":{groups:[{label:"Illustration",styles:[{id:"ink",label:"Ink",prompt:"ink illustration"},
        ...Array.from({length:18},(_,i)=>({id:"s"+i,label:"Illustration "+i,prompt:"style "+i}))]}]},
    "sam3d/process_image_to_pose_json":{pose_data:{canonical_keypoints_3d:[
        [0,-.88,0],[.04,-.91,0],[-.04,-.91,0],[.09,-.88,0],[-.09,-.88,0],
        [.2,-.64,0],[-.2,-.64,0],[.34,-.36,0],[-.34,-.36,0],[.11,0,0],[-.11,0,0],
        [.12,.41,0],[-.12,.41,0],[.12,.84,0],[-.12,.84,0]]}},
    "sam3d/render_mesh_overlay":{mesh:{}},
    "unicanvas/decompose/assets":{assets:{model:[{variant:"int8_convrot",installed:true}],encoder:[{variant:"w4a8",installed:true}],vae:[{installed:true}]}},
};
let png, data, holdSplit, holdAnalysis, holdGeneration, holdPose;
const analyzed=[], headStarted=Promise.withResolvers(), pendingHead=Promise.withResolvers(), pendingFins=Promise.withResolvers();
await page.route("**/*",async route=>{
    const req=route.request(), path=new URL(req.url()).pathname, key=path.slice("/vnccs/".length);
    if(path==="/")return route.fulfill({body:html,contentType:"text/html"});
    const js=body=>route.fulfill({body,contentType:"text/javascript"});
    if(path==="/scripts/app.js")return js("export const app={extensions:[],registerExtension(e){this.extensions.push(e)},graph:{_nodes:[]}}");
    if(path==="/scripts/api.js")return js("export const api={apiURL:p=>p,fetchApi:(...a)=>fetch(...a),addEventListener(){},removeEventListener(){}}");
    if(path==="/extensions")return route.fulfill({json:creatorRoot?["/extensions/vnccs-ui/vnccs_character_creator_v2.js"]:[]});
    if(creatorRoot&&path.startsWith("/vnccs-ui/")){
        const file=resolve(creatorRoot,path.slice(10));
        assert.ok(file.startsWith(resolve(creatorRoot)+sep));
        return js(await readFile(file));
    }
    if(path.startsWith("/web/")){
        const file=resolve(root,path.slice(5));
        assert.ok(file.startsWith(root.endsWith(sep)?root:root+sep));
        return js(await readFile(file));
    }
    const params=new URL(req.url()).searchParams;
    if(key==="cg-creator/characters/Aurelia"){
        const costume=params.get("costume")||"Empty";
        return route.fulfill({json:{character:"Aurelia",costumes:["Empty","Spring","Autumn"],costume,
            sprites:costume==="Empty"?[]:["Idle","Front"].map(pose=>({name:costume+" "+pose+".png"}))}});
    }
    if(key==="cg-creator/characters/Aurelia/sprite"){
        const img=params.get("sprite")==="Autumn Front.png"?data[""]:data["Jacket"];
        return route.fulfill({body:Buffer.from(img.split(",")[1],"base64"),contentType:"image/png"});
    }
    if(path==="/view") return route.fulfill({body:png,contentType:"image/png"});
    let json=responses[key]||{};
    const input=req.headers()["content-type"]?.includes("application/json")?req.postDataJSON():{};
    if(key==="unicanvas/decompose/assets" && params.has("tachie")){
        json={assets:{...json.assets,model:[{variant:params.get("tachie"),installed:true}]}};
    }else if(key==="unicanvas_state_upload"){
        snapshots.set(input.state_id,input.state);
        json={state_id:input.state_id,status:"ok"};
    }else if(key.startsWith("unicanvas_state/"))json={state:snapshots.get(key.split("/")[1])};
    else if(key==="flow/character"){
        const info=input.character_info;
        if(creatorRoot){
            assert.equal(info.face,"freckles");
            assert.equal(info.background_color,"Blue");
            assert.equal(info.framing,"cowboy_shot");
            assert.deepEqual(input.costume_info,{...responses.clothes_wizard,top:"Yellow hoodie"});
        }
        assert.match(info.hair,/red hair/);
        json={positive:[info.hair,info.style_prompt].join(", "),negative:"test"};
    }
    else if(key==="unicanvas/draw"){
        draws.push(input);
        if (holdPose) await holdPose.promise;
        json={image:{filename:"sample.png",type:"temp"}};
    }
    else if(key==="flow/plan"){
        if(holdAnalysis) await holdAnalysis.promise;
        analyzed.push(input.parent);
        if(analyzed.length===1){
            headStarted.resolve();
            await pendingHead.promise;
            return route.abort();
        }
        if(input.parent==="Fins")await pendingFins.promise;
        const parts=input.stage==="head"?["Mouth","Portrait"]:input.stage==="body"?["Head","Jacket","Fins"]:
            input.parent==="Fins"?["Left fin","Right fin"]:["Fabric"];
        json={layers:[...parts.map(name=>({name,description:"Extract "+name,role:name==="Head"?"head":"part"})),
            {name:"Background",description:"Empty backdrop",role:"background"}]};
    }else if(key==="unicanvas/decompose"){
        splits.push(input);
        if(holdGeneration) await holdGeneration.promise;
        if (holdSplit && input.layers[0].name==="Left fin") {await holdSplit;return route.abort()}
        json={layers:input.layers.map(spec=>({...spec,image:data[spec.name]||input.image}))};
    }
    return route.fulfill({json});
});
const frame=page.locator("#host");
const sourceControls = editor => editor.evaluate(el => {
    const root = el.shadowRoot;
    return [root.querySelector("#right"), ...root.querySelectorAll("#content > .wrap > .row:first-child > button")].map(item => {
        const {x,y,width}=item.getBoundingClientRect();
        return [x,y,width];
    });
});

const click=name=>page.getByRole("button",{name,exact:true}).last().click({timeout:5000});
const idle=async()=>{
    await page.waitForFunction(()=>window.studio&&!studio.job&&!studio.workspace.inert,null,{timeout:25000});
    assert.equal(await page.locator(".info.error").count(),0,await page.locator(".info").innerText());
};
async function capture(name,width=1440,height=960,scale=1){
    await page.evaluate(([w,h,s])=>{node.setSize([w,h]);host.style.transform="scale("+s+")"},[width,height,scale]);
    await page.waitForTimeout(160);
    const metrics=await page.evaluate(()=>[".workspace","header","nav","main","#left","#right","#content","footer",".actions"].map(sel=>{
        const el=studio.$(sel), b=el.getBoundingClientRect(), m=mount.getBoundingClientRect();
        return {sel,width:Math.round(b.width),height:Math.round(b.height),inside:b.top>=m.top-1&&b.left>=m.left-1&&b.right<=m.right+1&&b.bottom<=m.bottom+1,overflow:el.scrollWidth-el.clientWidth,vertical:el.scrollHeight-el.clientHeight};
    }));
    assert.ok(metrics.every(m=>m.inside&&(m.sel===".actions"&&name==="empty"||m.width>0&&m.height>0)&&m.overflow<=1),JSON.stringify(metrics));
    if(["creator","compact","wide","portrait","poses"].includes(name))assert.equal(metrics.find(m=>m.sel==="#content").vertical,0);
    await frame.screenshot({path:resolve(output,name+".png")});
    await writeFile(resolve(output,name+".geometry.json"),JSON.stringify({width,height,scale,metrics},null,2));
    console.log(name,width,height,scale,metrics.slice(4,6).map(m=>[m.width,m.height]));
    return (await page.locator("nav button").first().boundingBox()).height;
}
try{
    let socket, reply;
    await page.routeWebSocket("ws://localhost/vnccs/mcp/editor", connection => {
        socket = connection;
        socket.onMessage(message => reply(JSON.parse(message)));
    });
    await page.goto("http://localhost/");
    await idle();
    data=await page.evaluate(()=>Object.fromEntries(["","Head","Jacket","Fins","Portrait","Fabric","Left fin","Right fin","Mouth"].map(n=>[n,sample(n==="Portrait"?"Head":n)])));
    png=Buffer.from(data[""].split(",")[1],"base64");
    await capture("empty",1020,900,.8);
    const graphEditor=frame.locator(".vnccs-flow");
    assert.equal(await graphEditor.locator(".brand").count(),0);
    assert.doesNotMatch(await graphEditor.locator(".workspace").innerText(),/Character Creator/);
    const graphControls=await sourceControls(graphEditor);
    assert.equal(graphControls.length,4);
    await click("Create");
    assert.deepEqual(await sourceControls(graphEditor),graphControls);
    await click("Anima");
    if(creatorRoot){
        await click("Qwen Image 2.1");
        await click("Male");
        await capture("attributes");
        await click("Blue");
        await click("Anima");
        assert.ok(await page.getByRole("button",{name:"Alpha",exact:true}).isDisabled());
        assert.equal(await page.getByRole("button",{name:"Blue",exact:true}).getAttribute("aria-pressed"),"true");
        await page.getByRole("combobox",{name:"Framing"}).click();
        await page.getByRole("option",{name:"Cowboy shot"}).click();
        await click("Character wizard");
        await page.getByRole("dialog").locator("textarea").fill("A redhead in casual clothes with glasses");
        await capture("wizard");
        await click("Fill fields");
        await page.waitForFunction(()=>studio.state.costume?.face==="Glasses");
        await page.locator(".vnccs-common-wizard-reveal").first().waitFor({state:"detached"});
        await page.getByRole("textbox",{name:"Top",exact:true}).fill("Yellow hoodie");
        await page.locator(".creator-controls").evaluate(el=>el.scrollTop=el.scrollHeight);
        await capture("clothes");
        await page.locator(".creator-controls").evaluate(el=>el.scrollTop=0);
        await page.getByRole("combobox",{name:"Sampler"}).click();
        await page.getByRole("option",{name:"euler"}).click();
        await page.locator(".vnccs-style-summary").click();
        await page.locator(".vnccs-style-card").first().waitFor();
        await frame.screenshot({path:resolve(output,"styles.png")});
        await click("Ink");
        await click("Choose hair presets");await click("Red hair");await click("Apply");
        assert.equal(await page.locator('[data-key="hair"] .vnccs-creator-trait-text').textContent(),"red hair");
    }else{
        await page.locator('.style-picker select').selectOption("ink");
        await page.locator('[data-key="hair"] input').fill("red hair");
    }
    const normal=await capture("creator");
    const large=await capture("wide",3960,3000,.44);
    assert.ok(large/.44>2.5*normal);
    await capture("ultrawide",3440,1080,.5);
    const preview=await graphEditor.locator("#left").boundingBox();
    assert.ok(preview.width<preview.height*.8 && preview.width<3440*.5/3);
    await capture("compact",1020,900);
    const dice=graphEditor.getByRole("button",{name:"Toggle random seed"});
    assert.equal(await dice.getAttribute("aria-pressed"),"true");
    const slider=await page.locator("input.vnccs-creator-resolution-slider").boundingBox();
    await page.mouse.move(slider.x+10,slider.y+slider.height/2);await page.mouse.down();
    await page.mouse.move(slider.x+slider.width*.5,slider.y+slider.height/2);
    assert.equal(await page.locator(".vnccs-creator-resolution-value").textContent(),"2.5 MP");
    await page.mouse.up();
    await click("Create character");await idle();
    assert.equal(draws[0].settings.generation_mode,"anima");
    assert.match(draws[0].settings.positive,/ink illustration/);
    assert.ok(Number.isSafeInteger(draws[0].settings.seed)&&draws[0].settings.seed>0);
    assert.equal(await graphEditor.locator(".seed-row input").inputValue(),String(draws[0].settings.seed));
    await click("Illustrious");await dice.click();
    await graphEditor.locator(".seed-row input").fill("123456");
    await click("Create character");await idle();
    assert.equal(draws[1].settings.seed,123456);
    assert.equal(await dice.getAttribute("aria-pressed"),"false");
    assert.equal(draws[1].settings.generation_mode,"sdxl");
    assert.ok(!draws[0].pose_edit&&!draws[1].pose_edit);
    const beforeUpload=await sourceControls(graphEditor);
    let fileDialogs = 0;
    page.on("filechooser", () => fileDialogs++);
    await click("Upload");
    assert.equal(fileDialogs,0);
    const picker=page.waitForEvent("filechooser");
    await click("Upload character");
    await (await picker).setFiles({name:"Upload.png",mimeType:"image/png",buffer:png});
    await idle();
    assert.equal(await page.locator("#content p").textContent(),"Upload.png");
    assert.deepEqual(await sourceControls(graphEditor),beforeUpload);
    await capture("upload",3960,3000,.44);
    await click("VNCCS");await page.locator("select").click();
    await page.locator(".vnccs-custom-select-option").getByText("Aurelia",{exact:true}).click({timeout:3000});await idle();
    assert.equal(await page.locator(".sprite.chosen").getAttribute("aria-label"),"Spring Idle.png");
    await page.locator("select").last().click();
    await page.locator(".vnccs-custom-select-option").getByText("Autumn",{exact:true}).click();await idle();
    await click("Autumn Front.png");await idle();
    assert.equal(await page.evaluate(()=>studio.media.source.image===sample("")),true);
    await page.evaluate(()=>node.onConfigure());await idle();
    assert.equal(await page.locator(".sprite.chosen").getAttribute("aria-label"),"Autumn Front.png");
    await capture("sprites");
    await click("Prepare poses");await idle();await capture("poses",3960,3000,.44);
    assert.equal(await page.locator("textarea").count(),0);
    assert.ok(await graphEditor.locator("#pose-switch button").last().isDisabled());
    const posePanel = graphEditor.locator("#pose-panel");
    await posePanel.getByRole("button",{name:"Zoom in"}).click();
    assert.equal(await posePanel.locator("output").textContent(),"125%");
    assert.equal(await graphEditor.locator("#left output").textContent(),"100%");
    await posePanel.getByRole("button",{name:"Fit to view"}).click();
    const sizeLabel = graphEditor.locator(".pose-dimensions span");
    const oldSize = await sizeLabel.textContent();
    await graphEditor.locator("#content input[type=range]").press("End");
    assert.notEqual(await sizeLabel.textContent(),oldSize);
    assert.equal(await graphEditor.locator("#frame-size").textContent(),await sizeLabel.textContent());
    await click("Reset settings");
    assert.equal(await sizeLabel.textContent(),oldSize);
    await click("Generate A-pose");await idle();
    assert.ok(draws[2].settings.seed>0);
    assert.equal(await graphEditor.locator(".actions button:first-child:not(.primary)").textContent(),"Regenerate A-pose");
    assert.equal(await graphEditor.locator(".actions .primary:last-child").textContent(),"Portrait");
    assert.equal(await graphEditor.locator("#pose-switch button").last().getAttribute("aria-pressed"),"true");
    await click("Pose guide");
    assert.ok(await page.evaluate(()=>studio.$("#pose-frame img").src===studio.media.frames[0].image &&
        studio.$("#view img").src===studio.media.source.image));
    await posePanel.getByRole("button",{name:"Result",exact:true}).click();
    assert.ok(await page.evaluate(()=>studio.$("#pose-frame img").src===studio.media.full.image));
    const original=await page.evaluate(()=>({...studio.state.refs}));
    const frames=snapshots.get(original.frames).flow;
    assert.equal(frames.length,1);
    assert.equal(draws[2].pose_edit.image1,frames[0].image);
    assert.equal(draws[2].settings.positive,frames[0].positive);
    // Older saves can still include a second mannequin. Portrait must ignore it.
    frames.push({image:data["Jacket"],width:144,height:256});
    await page.evaluate(()=>node.onConfigure());await idle();
    await click("Portrait");await idle();
    assert.deepEqual(await page.evaluate(()=>studio.state.refs),original);
    assert.equal(await posePanel.locator("#pose-frame img").getAttribute("src"),null);
    assert.ok(await posePanel.locator("#pose-frame img").isHidden());
    await page.evaluate(()=>node.onConfigure());await idle();
    assert.equal(await page.evaluate(()=>studio.state.refs.frames),original.frames);
    await capture("portrait",1020,900);await dice.click();
    await click("Generate portrait");await idle();
    const portrait=draws[3];
    assert.equal(portrait.settings.seed,draws[2].settings.seed);
    assert.equal(portrait.pose_edit,undefined);
    assert.equal(portrait.settings.edit_use_layers_as_reference,false);
    assert.deepEqual(portrait.settings.edit_reference_images,[snapshots.get(original.source).flow.image]);
    assert.equal(portrait.settings.positive,`Draw character's portrait closeup.
The head is facing straight ahead.
The head is not tilted.
Portrait view, showing the shoulders.
Upscale image.`);
    assert.equal(portrait.inference_size.width,portrait.inference_size.height);
    assert.ok(await posePanel.locator("#pose-frame img").isVisible());
    assert.ok(await page.evaluate(()=>studio.$("#pose-frame img").src===studio.media.portrait.image));
    const savedPortrait = await page.evaluate(()=>studio.state.refs.portrait);
    holdPose = Promise.withResolvers();
    const pendingPose = page.waitForRequest(request=>request.url().endsWith("/unicanvas/draw"));
    await click("Regenerate portrait");
    await pendingPose;
    await click("Stop");
    holdPose.resolve();
    holdPose = null;
    await idle();
    assert.equal(await page.evaluate(()=>studio.state.refs.portrait),savedPortrait);
    await click("Head layers");
    await idle();
    assert.equal(analyzed.length,0);
    await click("Analyze");
    await page.locator(".analysis-group.active").waitFor();
    await headStarted.promise;
    await click("Stop");
    pendingHead.resolve();
    await idle();
    for(const [index,label] of ["Body layers","Detail layers","View result"].entries()){
        await idle();
        await page.locator(".ming-models .is-picker-head").waitFor();
        assert.equal(analyzed.length,[1,2,3][index]);
        await click("Analyze");
        if(index===2){
            await page.locator(".analysis-group.active").getByText("Fins",{exact:true}).waitFor();
            assert.match(await page.locator(".analysis-group").first().textContent(),/Fabric/);
            await capture("analysis");
            pendingFins.resolve();
        }
        await idle();
        assert.equal(await page.locator(".prompt textarea").count(),[3,4,5][index]);
        assert.equal(splits.length,index);
        if(index===1){
            await page.locator("textarea").first().fill("Edited alignment head");
            await click("Head");await click("Body");await idle();
            assert.equal(await page.locator("textarea").first().inputValue(),"Edited alignment head");
            await capture("plan");
        }
        await click("Confirm & generate");await idle();
        if(index===0){
            assert.match(await page.locator(".info").innerText(),/Skipped empty layers · Mouth/);
            assert.deepEqual(await page.evaluate(()=>studio.media.head.map(layer=>layer.name)),["Portrait"]);
        }
        if(index===1){
            await click("Review prompts");
            const picker=page.locator(".ming-models");
            await picker.locator(".is-picker-head").click();
            await picker.locator(".vnccs-creator-model-picker-menu").getByText(/Clean V2/).click();
            await idle();
            assert.match(await picker.locator(".is-picker-head").innerText(),/Clean V2/i);
            assert.equal(analyzed.length,3);
            await page.getByRole("button",{name:"Analyze",exact:true}).waitFor();
            await picker.locator(".is-picker-head").click();
            await picker.locator(".vnccs-creator-model-picker-menu").getByText(/Standard/).click();
            assert.equal(await page.locator(".prompt textarea").first().inputValue(),"Edited alignment head");
            await click("Back");
        }
        if(index===2)await capture("after");
        await click(label);
    }
    assert.deepEqual(analyzed,["Portrait","Portrait","Full body","Jacket","Fins"]);
    assert.equal(splits[1].layers[0].description,"Edited alignment head");
    await click("Toggle Fins");
    assert.equal(await page.locator(".composite img[hidden]").count(),2);
    await click("Toggle Portrait");
    assert.equal(await page.locator(".composite img[hidden]").count(),3);
    await click("Toggle Portrait");
    const raw=await page.evaluate(()=>node.widgets[0].value);
    assert.ok(!raw.includes("base64"));
    await page.evaluate(()=>node.onConfigure());await idle();
    assert.equal(await page.locator(".composite img[hidden]").count(),2);
    await capture("result",1550,1000,1.1);
    await click("Zoom in");
    assert.equal(await graphEditor.locator("#left .tools output").textContent(),"125%");
    await click("Fit to view");
    const stage=await page.locator("#stage").boundingBox();
    await page.mouse.move(stage.x+100,stage.y+100);await page.mouse.down();
    for(const delta of [22,44]){
        await page.mouse.move(stage.x+100+delta,stage.y+100);
        const dx=await page.evaluate(()=>new DOMMatrix(getComputedStyle(studio.view).transform).m41);
        const ratio=await page.evaluate(()=>studio.view.clientWidth/studio.view.getBoundingClientRect().width);
        assert.ok(Math.abs(dx-delta*ratio)<1);
    }
    await page.mouse.up();
    const download=page.waitForEvent("download",{timeout:7000});
    await click("Save PSD");await idle();
    const bytes=await readFile(await (await download).path());
    const {layers,rgba}=await page.evaluate(async b=>{
        const {readPsd}=await import("/web/vendor/ag-psd.bundle.mjs");
        const psd=readPsd(Uint8Array.from(atob(b),c=>c.charCodeAt(0)).buffer);
        const ctx=psd.canvas.getContext("2d");
        const pixel=(x,y)=>ctx.getImageData(x*psd.width/144,y*psd.height/256,1,1).data;
        return {layers:psd.children.flatMap(g=>g.children.map(l=>[l.name,l.hidden])),
            rgba:[...pixel(72,35),...pixel(20,90)]};
    },bytes.toString("base64"));
    assert.deepEqual(layers,[["Right fin",true],["Left fin",true],["Fabric",false],["Portrait",false]]);
    assert.deepEqual(rgba,[251,180,119,255,0,0,0,0]);
    await click("Details");await click("Review prompts");
    let unblock;
    holdSplit=new Promise(resolve=>{unblock=resolve});
    await click("Confirm & generate");
    await page.waitForFunction(()=>studio.job?.label?.includes("Separating Fins"));
    await click("Stop");
    unblock();
    await idle();
    await click("Result");
    assert.equal(await page.evaluate(()=>node.widgets[0].value),raw);
    const flow=args=>page.evaluate(async a=>{
        const {flowCommand}=await import("/web/flow/mcp.mjs?v=20261212-vnccs");
        return flowCommand(studio,"flow",a);
    },args);
    const {revision,refs,complete}=await flow({action:"inspect"});
    assert.equal(complete,true);
    assert.match((await flow({action:"preview",stage:"result",max_side:256})).image,/^data:image\/png/);
    await assert.rejects(flow({action:"generate",stage:"body",revision:revision-1}),/Inspect again/);
    await assert.rejects(flow({action:"analyze",stage:"portrait",revision}),/head, body or detail/);
    await flow({action:"generate",stage:"detail",parent:1,model:"standard",revision,layers:[
        {role:"part",name:"Jacket",description:"Entire jacket."},
        {role:"background",name:"Background",description:"Transparent."},
    ]});
    await idle();
    const updated=await flow({action:"inspect"});
    assert.equal(updated.layers.detail_1[0].name,"Jacket");
    for(const key of ["body","head","detail_2"])assert.equal(updated.refs[key],refs[key]);
    await flow({action:"generate",stage:"head",revision:updated.revision,layers:[
        {role:"part",name:"Portrait",description:"Face only."},
        {role:"background",name:"Background",description:"Transparent."},
    ]});
    await idle();
    const recut=await flow({action:"inspect"});
    assert.notEqual(recut.refs.head,updated.refs.head);
    for(const key of ["portrait","body","detail_1","detail_2"])assert.equal(recut.refs[key],updated.refs[key]);
    // Exercise the registered sidebar independently of the graph through the MCP transport.
    await page.route("**/vnccs/mcp/enabled", route => route.fulfill({json:{enabled:true}}));
    const recutState = await page.evaluate(()=>node.widgets[0].value);
    const openSidebar = () => page.evaluate(() => {
        railButton.classList.add("side-bar-button-selected");
        tab.render(sideMount);
    });
    await page.evaluate(async () => {
        const {app} = await import("/scripts/app.js");
        const ext = app.extensions.find(e => e.name === "VNCCS.Flow");
        window.flowSetting = ext.settings.find(s => s.id==="VNCCS.Flow.StandaloneSidebar");
        app.extensionManager = {
            setting:{get:()=>false},
            registerSidebarTab(t){
                if(window.tab) throw Error("Flow registered twice");
                window.tab = t;
            },
            unregisterSidebarTab(id){
                if(id!==tab.id) throw Error("Wrong sidebar removed");
                window.tab = null;
            },
        };
        ext.setup();
        if(window.tab) throw Error("Ignored disabled setting");
        app.extensionManager.setting.get=()=>undefined;
        ext.setup();
        flowSetting.onChange(true);
        const style = document.createElement("style");
        style.textContent = `
        :root{--base-background:#171719;--interface-panel-surface:#252527;--secondary-background:#333336;
        --base-foreground:#eee;--interface-stroke:#454547;--muted-foreground:#b6b6bb;
        --p-primary-color:#74abf8;--primary-background:#2563cc;--primary-fg:white;--content-hover-bg:#394960}
        .side-tool-bar-container{position:fixed!important;inset:0 auto 0 0;width:52px;background:#222}
        #railButton{color:#fff;background:#393939;width:100%;height:56px;border:none;display:grid;place-items:center;font-size:12px}
        #railButton i{font-size:18px}
        .bottom-panel{position:fixed!important;inset:auto 0 0 52px;height:24px;background:#292929}
        `;
        document.head.append(style);
        document.body.insertAdjacentHTML("beforeend", `<nav class="side-tool-bar-container"><button id="railButton" data-testid="${tab.id}-tab-button"><i class="${tab.icon}"></i>${tab.title}</button></nav>
            <div class="side-bar-panel"><div id="sideMount"></div></div><div class="bottom-panel"></div>`);
        host.classList.add("graph-canvas-panel");
    });
    await openSidebar();
    const standalone = page.locator(".vnccs-uc2-standalone-shell .vnccs-flow-standalone");
    const ready = async () => {
        await standalone.locator(".workspace:not([inert]) nav button").first().waitFor();
        for (let i=0; i<50 && !socket; i++) await page.waitForTimeout(40);
        assert.ok(socket);
    };
    await ready();
    assert.equal(await page.locator("#railButton").textContent(),"Flow");
    assert.match(await page.locator("#railButton i").evaluate(el=>getComputedStyle(el,"::before").maskImage),/image\/svg/);
    assert.equal(await standalone.locator(".brand").count(),0);
    assert.doesNotMatch(await standalone.locator(".workspace").innerText(),/Character Creator/);
    await page.evaluate(()=>flowSetting.onChange(false));
    assert.equal(await page.evaluate(()=>window.tab),null);
    await standalone.waitFor({state:"detached"});
    socket=null;
    await page.evaluate(()=>flowSetting.onChange(true));
    await openSidebar();
    await ready();
    const send = async (tool, args, session) => {
        const {promise,resolve,reject} = Promise.withResolvers();
        reply = resolve;
        const timeout = setTimeout(()=>reject(new Error("MCP timeout")),5000);
        socket.send(JSON.stringify({id:"flow",tool,args,session}));
        const message = await promise.finally(()=>clearTimeout(timeout));
        assert.equal(message.error,undefined);
        return message.result;
    };
    const sessions = async () => (await send("sessions",{})).sessions;
    const editors = await sessions();
    assert.deepEqual(editors.map(e => [e.mode,e.ready,e.node_id]),[["flow",true,null]]);
    assert.deepEqual((await send("flow",{action:"inspect"},editors[0].id)).refs,{});
    const checkScreen = async (name,width,height) => {
        await page.setViewportSize({width,height});
        await page.waitForTimeout(170);
        const bounds = await standalone.evaluate(el=>{
            const box=el.getBoundingClientRect();
            const metrics=["header","nav","main","#left","#right","#content","footer",".actions"].map(sel=>{
                const item=el.shadowRoot.querySelector(sel), r=item.getBoundingClientRect();
                return {sel,inside:r.x>=box.x-1&&r.right<=box.right+1&&r.y>=box.y-1&&r.bottom<=box.bottom+1,
                    overflow:item.scrollWidth-item.clientWidth,width:r.width,height:r.height};
            });
            return {x:box.x,width:box.width,height:box.height,metrics};
        });
        await page.screenshot({path:resolve(output,name+".png")});
        assert.deepEqual([bounds.x,bounds.width,bounds.height],[52,width-52,height-24]);
        assert.ok(bounds.metrics.every(m=>m.inside&&m.overflow<=1),JSON.stringify(bounds));
        await writeFile(resolve(output,name+".geometry.json"),JSON.stringify(bounds,null,2));
        console.log(name,width,height);
    };
    await checkScreen("sidebar-empty",1366,768);
    const switchSource = async name => {
        const previous = fileDialogs;
        await standalone.getByRole("button",{name,exact:true}).click();
        assert.equal(fileDialogs,previous);
        if (name==="Upload") {
            const chooser = page.waitForEvent("filechooser");
            await standalone.getByRole("button",{name:"Upload character"}).click();
            await (await chooser).setFiles([]);
            assert.equal(fileDialogs,previous+1);
        }
    };
    for (const [width,height] of [[1366,768],[3440,1440],[390,844]]) {
        await page.setViewportSize({width,height});
        const initial = await sourceControls(standalone);
        assert.equal(initial.length,4);
        for (const source of ["Upload","Create","VNCCS"]) {
            await switchSource(source);
            assert.deepEqual(await sourceControls(standalone),initial,source+" moved the controls at "+width);
        }
    }
    await switchSource("Create");
    await checkScreen("sidebar-create",390,844);
    await checkScreen("sidebar-create-wide",3440,1440);
    const wide = await standalone.locator("#left").boundingBox();
    assert.ok(wide.width<wide.height*.8 && wide.width<3440/3);
    await checkScreen("sidebar-create-wider",3840,1440);
    assert.equal((await standalone.locator("#left").boundingBox()).width,wide.width);
    await standalone.getByRole("button",{name:"Male",exact:true}).click();
    const active = await standalone.locator(".vnccs-creator-segmented-btn.is-active,.vnccs-creator-tab.is-active")
        .evaluateAll(async items=>{
            await Promise.all(items.flatMap(el=>el.getAnimations().map(animation=>animation.finished)));
            return items.map(el=>{
                const css=getComputedStyle(el);
                return [css.backgroundColor,css.boxShadow,getComputedStyle(el.parentElement,"::before").content];
            });
        });
    assert.equal(active.length,3);
    for (const style of active) assert.deepEqual(style,["rgb(57, 73, 96)","none","none"]);
    await checkScreen("sidebar-desktop",1440,900);
    await checkScreen("sidebar-compact",1024,600);
    await checkScreen("sidebar-small",320,568);
    await page.evaluate(()=>railButton.classList.remove("side-bar-button-selected"));
    await standalone.waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>document.body.classList.contains("vnccs-flow-standalone-mode")),false);
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(async ()=>{
        const {app} = await import("/scripts/app.js");
        app.extensionManager.registerSidebarTab = t=>{window.canvasTab=t};
        app.extensions.find(e=>e.name==="VNCCS.UniCanvas").settings
            .find(s=>s.id==="VNCCS.UniCanvas.StandaloneSidebar").onChange(true);
        railButton.insertAdjacentHTML("afterend",`<button id="canvasButton" class="side-bar-button-selected" data-testid="${canvasTab.id}-tab-button">UC</button>`);
        canvasTab.render(sideMount);
    });
    await page.locator(".vnccs-uc2-standalone-shell .vnccs-uc-standalone").waitFor();
    await page.evaluate(()=>canvasButton.classList.remove("side-bar-button-selected"));
    await openSidebar();
    await ready();
    assert.equal(await page.locator(".vnccs-uc2-standalone-shell").count(),1);
    assert.equal(await standalone.locator(".creator-layout").count(),1);
    await page.evaluate(value=>{
        canvasTab.destroy();
        tab.destroy();
        if (JSON.parse(localStorage.getItem(tab.id)).sourceMode!=="Create") throw Error("Missing editor state");
        localStorage.setItem(tab.id,value);
    },raw);
    socket=null;
    await openSidebar();
    await ready();
    const [editor] = await sessions();
    const command = args=>send("flow",args,editor.id);
    const inspect = ()=>command({action:"inspect"});
    const settled = async ()=>{
        let result;
        for (let i=0; i<100; i++) {
            await page.waitForTimeout(60);
            result=await inspect();
            if(!result.running) break;
        }
        assert.equal(result.running,false);
        assert.equal(result.error,false,result.status);
        return result;
    };
    const changeStage = name => standalone.locator("nav").getByRole("button",{name,exact:true}).click();
    await changeStage("A-pose");
    await standalone.locator("#pose-switch").getByRole("button",{name:"Pose guide"}).click();
    await checkScreen("sidebar-full",1600,950);
    const panel = standalone.locator("#pose-panel");
    const fullPanel = await panel.boundingBox();
    await changeStage("Portrait");
    assert.equal(await panel.getByRole("button",{name:"Pose guide"}).count(),0);
    await checkScreen("sidebar-portrait",1600,950);
    assert.deepEqual(await panel.boundingBox(),fullPanel);
    for (const [width,height] of [[320,568],[390,844],[812,375],[1024,600],[3440,1440]]) {
        await page.setViewportSize({width,height});
        await page.waitForTimeout(80);
        const overflow = await standalone.evaluate(el=>[...el.shadowRoot.querySelectorAll(
            "main,.bar,#pose-panel,.pose-layout,#content,.actions"
        )].filter(item=>item.scrollWidth>item.clientWidth+1).map(item=>item.id||item.className));
        assert.deepEqual(overflow,[],String(width));
        for (const control of [standalone.locator("#content select").first(),standalone.locator("#content input[type=number]").last(),
            standalone.getByRole("button",{name:"Toggle random seed"}),
            standalone.getByRole("button",{name:"Regenerate portrait"})]) {
            await control.scrollIntoViewIfNeeded();
            assert.ok(await control.evaluate(el=>{
                const r = el.getBoundingClientRect();
                return el.getRootNode().elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button,select,input")===el;
            }),"Obscured control at "+width);
        }
    }
    await changeStage("Result");
    const current = await inspect();
    assert.equal(current.complete,true);
    await checkScreen("sidebar-result",2560,1080);
    const light = await page.addStyleTag({content:`:root{color-scheme:light;--base-background:#f4f5f6;
        --interface-panel-surface:white;--secondary-background:#f2f2f3;--base-foreground:#161616;
        --muted-foreground:#555;--interface-stroke:#ddd;--content-hover-bg:#dbeaff;--p-primary-color:#2563cc}`});
    await checkScreen("sidebar-light",1170,820);
    await light.evaluate(el=>el.remove());
    await command({action:"preview",stage:"body",index:1});
    await standalone.locator(".mcp-preview").waitFor();
    await checkScreen("sidebar-preview",812,375);
    await standalone.getByRole("button",{name:"Zoom in"}).click();
    assert.match(await standalone.locator(".mcp-preview img").evaluate(el=>el.style.transform),/1\.25/);
    await standalone.getByRole("button",{name:"Close preview"}).click();
    holdAnalysis = Promise.withResolvers();
    const analyzePart = revision=>command({action:"analyze",stage:"detail",parent:1,model:"standard",revision});
    const analysis = await analyzePart(current.revision);
    await standalone.locator(".analysis-group.active").waitFor();
    await checkScreen("sidebar-running",1280,720);
    const stopped = await command({action:"stop",revision:analysis.revision});
    assert.equal(stopped.running,false);
    assert.equal(stopped.status,"Stopped");
    holdAnalysis.resolve();
    holdAnalysis = null;
    await analyzePart(stopped.revision);
    const analyzedPart = await settled();
    await standalone.locator(".prompts").waitFor();
    await checkScreen("sidebar-plan",375,740);
    await checkScreen("sidebar-plan-small",320,568);
    await checkScreen("sidebar-plan-wide",3440,1440);
    holdGeneration = Promise.withResolvers();
    const manual = structuredClone(analyzedPart.plans.detail.standard[1]);
    manual[0].description = "Purple jacket fabric";
    await command({action:"generate",stage:"detail",parent:1,revision:analyzedPart.revision,model:"standard",layers:manual});
    assert.equal((await inspect()).running,true);
    assert.equal(await standalone.locator(".prompts textarea").first().inputValue(),manual[0].description);
    assert.match(await standalone.locator(".activity").textContent(),/generate/);
    await checkScreen("sidebar-generating",1366,768);
    holdGeneration.resolve();
    holdGeneration = null;
    const detail = await settled();
    assert.equal(detail.layers.detail_1[0].name,"Fabric");
    await checkScreen("sidebar-details",1680,960);
    const exported = page.waitForEvent("download",{timeout:7000});
    await command({action:"export",revision:detail.revision});
    assert.match((await exported).suggestedFilename(),/\.psd$/i);
    const saved = await settled();
    await page.evaluate(()=>tab.destroy());
    socket=null;
    await openSidebar();
    await ready();
    const [reopened] = await sessions();
    assert.notEqual(reopened.id,editor.id);
    const restored = await send("flow",{action:"inspect"},reopened.id);
    assert.deepEqual(restored.refs,saved.refs);
    assert.deepEqual(restored.plans,saved.plans);
    assert.equal(await page.evaluate(()=>node.widgets[0].value),recutState);
    await page.evaluate(()=>tab.destroy());
    assert.equal(await page.evaluate(()=>document.querySelectorAll(".vnccs-uc2-standalone-shell").length),0);
    await page.evaluate(()=>node.onRemoved());
    assert.deepEqual(errors,[]);
}catch(error){
    console.error(await page.locator(".info").last().textContent({timeout:500}).catch(()=>"-"));
    await page.screenshot({path:resolve(output,"error.png")});
    throw error;
}finally{await browser.close()}
