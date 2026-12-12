# Manual Flow examples

These are independent `vnccs_flow` arguments. Replace `session_id`,
`revision`, model, indices and visual traits for the actual character.
Check authorization before generating. Choose the relevant example only.
Parent indices depend on the actual outputs.

## Head with either Tachie profile

This portrait has a visible nose, two eyes, brows and a short haircut.
For a raised hood, place `Headwear` before the hair and describe the fabric.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":12,
  "stage":"head","model":"turbo",
  "layers":[
    {"name":"Front Hair","role":"part","description":"Chestnut bangs with bright tapered streaks and two curved locks framing the cheeks."},
    {"name":"Eyebrows","role":"part","split":"Eyebrow","description":"Both narrow dark brown arches just above the eyes, partly covered by the fringe."},
    {"name":"Eyes","role":"part","split":"Eye","description":"Both large amber eyes with dark pupils, white reflections, pale sclera and thick upper lashes."},
    {"name":"Nose","role":"part","description":"Small warm brown angled stroke at the center of the face below the eyes."},
    {"name":"Mouth","role":"part","description":"Short closed rose-brown line curving slightly downward above the pointed chin."},
    {"name":"Head (Source Base)","role":"part","description":"Continuous warm peach facial skin with a pointed chin, soft cheek shading and two rounded ears."},
    {"name":"Back Hair","role":"part","description":"Smooth chestnut bob with curled tips behind the ears and jaw."},
    {"name":"Neck and Clothing","role":"discard","description":"Exposed neck below the chin and white sailor collar across the shoulders."},
    {"name":"Background","role":"background","description":"Plain white backdrop."}
  ]
}
```

## Body with Standard

The skirt is separate. The bow stays with the blouse until Details.
For a one-piece dress, replace the blouse with the dress and omit the skirt.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":19,
  "stage":"body","model":"standard",
  "layers":[
    {"name":"Head","role":"head","description":"Complete head with short chestnut hair, amber eyes and pointed chin ending at the jaw."},
    {"name":"Blouse","role":"part","description":"White central blouse with navy sailor collar, red chest bow and exposed neck up to the jaw, excluding sleeves."},
    {"name":"Arms, Sleeves and Hands","role":"part","description":"Both complete arms angled outward from shoulders to fingertips, with puffed white sleeves, navy cuffs and bare forearms."},
    {"name":"Skirt","role":"part","description":"Navy pleated skirt from waistband to flared hem with a short gold zipper on the right."},
    {"name":"Legs and Footwear","role":"part","description":"Both bare legs from under the skirt through the ankles and both white sneakers with red laces."},
    {"name":"Background","role":"background","description":"Plain flat white background."}
  ]
}
```

## Body with Tachie Clean V2

The same outfit illustrates an absent accessory slot and a multi-slot head
guide. For Classic V1, use `turbo` and adapt the hair boundaries following
the [profile rules](layers.md#body-by-profile). Review every caption against
the current image even when switching only the model.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":19,
  "stage":"body","model":"turbo_v2",
  "layers":[
    {"name":"Accessories","role":"discard","description":"Accessories absent, leave this layer transparent."},
    {"name":"Front Hair","role":"head","description":"Chestnut front hair with tapered bangs and two side locks crossing the cheeks."},
    {"name":"Eyebrows","role":"head","description":"Both slender brown eyebrows arching beneath the bangs."},
    {"name":"Eyes","role":"head","description":"Both amber eyes with dark upper lashes, bright reflections and dark brown pupils."},
    {"name":"Mouth","role":"head","description":"Short closed mouth with a slightly downturned center below the nose."},
    {"name":"Head (Source Base)","role":"head","description":"Continuous peach face skin with attached ears and tapered jaw, solid behind eyes and mouth, ending at chin."},
    {"name":"Arms, Sleeves and Hands","role":"part","description":"Both complete arms from shoulders to fingertips including puffed white sleeves, navy cuffs and bare hands angled outward."},
    {"name":"Blouse","role":"part","description":"Central white blouse continuous behind hair, sailor collar with navy edging, red chest bow and full neck up to jaw, without arms."},
    {"name":"Skirt","role":"part","description":"Navy pleated skirt from waistband to flared hem, with a short gold zipper on the right."},
    {"name":"Legs and Footwear","role":"part","description":"Both complete bare legs below the skirt through both feet in white sneakers with red laces."},
    {"name":"Back Hair","role":"head","description":"Short dark chestnut back hair curving behind both ears and the jaw."},
    {"name":"Background","role":"background","description":"Remaining background, plain white with no texture."}
  ]
}
```

## Details for the face base

Here `layers.body[0].role` is `head`. The portrait includes a layer named
`Head (Source Base)`. Its preview shows both ears and residual neck skin.
Omit the Neck slot if there is no neck in the cutout.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":26,
  "stage":"detail","parent":0,"model":"turbo",
  "layers":[
    {"name":"Face Base","role":"part","description":"Smooth peach oval from rounded forehead to the sharp chin, warm shading along the jaw, excluding ears and neck."},
    {"name":"Ears","role":"part","split":"Ear","description":"Both small peach ears with darker curved inner folds projecting beside the cheeks."},
    {"name":"Neck","role":"discard","description":"Narrow strip of shaded skin descending below the pointed chin."},
    {"name":"Background","role":"background","description":"Empty transparent background."}
  ]
}
```

## Details for the upper garment and full neck

Here `layers.body[2]` is the blouse. Also inspect the full-pose head guide.
The `Head` discard slot brings it into this pass to recover upper neck pixels.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":29,
  "stage":"detail","parent":2,"model":"turbo_v2",
  "layers":[
    {"name":"Head","role":"discard","description":"Complete head above the jaw, with face, ears and all chestnut hair down to the tips."},
    {"name":"Bow","role":"part","description":"Scarlet chest bow with central knot, two folded loops, narrow strips to the collar and dangling ends."},
    {"name":"Collar","role":"part","description":"Both folded white sailor collar edges with navy stripes meeting at the V-shaped neckline."},
    {"name":"Blouse","role":"part","description":"White blouse fabric from shoulders to hem, small front buttons and soft folds, with an empty neckline."},
    {"name":"Neck","role":"part","description":"Continuous peach neck from behind the chin through the collarbones to the bottom of the neckline, including jaw shadow. Skin only."},
    {"name":"Background","role":"background","description":"Empty transparent background."}
  ]
}
```

## Details for jointed limbs

Here `layers.body[1]` contains two separate arms. Expect six parts when each
segment produces two distinct islands.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":32,
  "stage":"detail","parent":1,"model":"turbo_v2",
  "layers":[
    {"name":"Upper Arms and Sleeves","role":"part","split":"Upper Arm","description":"Both upper arms from shoulders to elbows, including puffed white sleeves and striped navy cuffs."},
    {"name":"Forearms","role":"part","split":"Forearm","description":"Both bare forearms tapering from the elbows to narrow wrists, angled outward."},
    {"name":"Hands","role":"part","split":"Hand","description":"Both relaxed hands from wrists to fingertips, thumbs facing inward and long fingers pointing down."},
    {"name":"Background","role":"background","description":"Empty transparent background."}
  ]
}
```

## Preserve an indivisible part

Here `layers.body[3].name` is exactly `Skirt` and the skirt has no separate
moving elements. If the parent name differs, match it character for character.

```json
{
  "action":"generate","session_id":"SESSION_ID","revision":35,
  "stage":"detail","parent":3,"model":"turbo_v2",
  "layers":[
    {"name":"Skirt","role":"part","description":"Navy pleated skirt with a short gold zipper and flared hem."},
    {"name":"Background","role":"background","description":"Empty transparent background."}
  ]
}
```

## Other silhouettes

- **One visible arm and a cape.** Use a caption such as `Single visible arm
  on the viewer's right, bronze gauntlet from elbow to fingertips.` Omit
  `split`. If the cape covers the far shoulder, put that section ahead of
  the far shoulder. Assign only the rear portion to the back group.
- **Two pairs of wings.** Give each visible pair a Body parent identified
  by its attachment points and depth. For instance, `Both large translucent
  green upper wings with gold veins behind the shoulders.` Describe the lower
  pair by its own color and contour. In Details, use `Upper Wing` and
  `Lower Wing` as the respective `split` values for disjoint pairs.
- **Long braid.** Choose one boundary between the portrait and lower length,
  such as a tie at the shoulder. Keep the length in Body at its true depth.
  A braid falling across the chest belongs in front of the torso. Check the
  join for gaps and duplication after the portrait replaces the guide.
