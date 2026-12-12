# Live2D layer planning

## Read the image

1. Trace the silhouette from the crown to the frame edge, then inspect each
   side separately. Follow each visible limb from its attachment to its tip.
   Sleeves count as evidence of arms. Check partial occlusions, asymmetry,
   carried objects, hair extensions and shapes behind the figure.
2. Identify what covers what. Imagine turning the head, lifting an arm and
   tilting the torso. Which pieces stay fixed, follow a joint or swing freely?
   Separate by motion and depth. Keep tiny buttons, seams, prints, piping,
   zippers, fixed decorations, shading and folds on their moving surface.
3. Assign each visible feature to exactly one owner per pass. Specify where
   each neighboring part begins and ends. Resolve omissions and duplicates.
   Separate parent groups first. Details replace their parent in the result.
4. Order front to back. A near hand in front of the chest and a far arm
   behind the torso may need different Body parents. PSD group children
   stay together. Details cannot interleave them with a sibling group.

## Write the manual layers array

- Use 2–16 slots per pass including background and at least one `part`.
  Choose the smallest useful set. If space is tight, move subdivisions to
  their parent's detail pass. Protect registration, joints and key overlaps.
- Supply only `name` (1–160 characters), `description` (1–1024), `role` and
  optional `split` (1–100). Use nonempty English strings and short distinct
  names within each group. Preserve functional names given below. When
  editing a local plan, copy only these fields. Omit internal fields such
  as `paired`, `arms_visible`, rectangles and indices.
- `part` keeps pixels. `head` is mandatory in Body and forbidden elsewhere.
  It supplies alignment. `discard` separates unwanted content so it stays
  out of the result. End with exactly one `background`. Describe the actual
  backdrop. For transparent input use `Empty transparent background.`
  The preview checkerboard belongs to the interface.
- Write one self-contained English caption per slot, typically 8–25 words.
  Include the subject, distinctive colors, shape, position, endpoints,
  visible markings and side differences. For neighboring regions of similar
  color, use landmarks such as `from the striped cuff to the narrow wrist`.
  Favor positive descriptions. A short exclusion can resolve a specific
  leak. Avoid generic anatomy, invented traits and long negative lists.
- Flow supplies the layer count, numbering and Ming prompt wrapper. Send
  just the array. Manual plans bypass local planner normalization. Check
  the exact sequence and names before submitting.

## Bilateral parts

- For two horizontally separated matching parts at the same depth, use
  one plural slot. Start the caption with `Both`, `Two` or `A pair of`.
  Describe differences from the **viewer's** left and right. In Head or
  Details set `split` to a side-neutral singular label such as `Eye`,
  `Eyebrow`, `Ear`, `Upper Arm` or `Wing`. Flow labels alpha islands
  `Left Eye` and `Right Eye`. Never add `split` to an already sided slot.
- Keep a pair together without `split` in Body when depth allows. For a
  lone visible side, name it explicitly and omit `split`. Connected,
  overlapping, vertically stacked or very unequal silhouettes may remain
  a single output. Inspect the result. If needed, describe `Near` and
  `Far` separately in depth order or identify each side by distinct
  visual landmarks, without splitting twice.
- Legs have a special case below. For multiple pairs or extra limbs,
  distinguish each pair or individual by height, attachment and markings.
  A single `split` can only separate two sides.

## Head

Follow visible overlaps. Isolate a hat or raised hood with its fabric rim
from the fringe. Then consider front locks, glasses, brows and eyes, nose,
mouth, `Head (Source Base)` and rear hair. Describe strand direction,
frame outline, iris color, reflections, brow curve and mouth line. Omit
a fully covered eye or a nose implied only by soft shading.

- With Tachie, place `Eyebrows` before `Eyes`. Include lashes, whites,
  pupils and highlights with complete eyes. With Standard, a detailed
  portrait with clear boundaries can support `Eyelashes`, `Irises` and
  `Eye Whites` in that order in place of `Eyes`. Never include both the
  complete eyes and their components.
- Keep one `Head (Source Base)` with role `part`. Describe continuous
  facial skin, the outline down to the chin and attached ears, excluding
  extracted features, hair and clothing. Refine ears later. Put visible
  portrait neck, shoulders and clothing in `Neck and Clothing` with role
  `discard`. End with the background.
- Check that hair contains no hood fabric or cheek skin, the mouth has
  left the base, eyes and brows separate correctly and the portrait will
  fit the Body guide. Choose a shared boundary for long hair so the same
  length does not appear twice.

## Body by profile

Check the profile for this stage. Inspect the large groups before Details.
Adapt the layout to the actual anatomy and clothing.

**`standard` · Ming 0.2** — typical frontal A-pose order

1. `Head` with role `head`. One complete head from crown to jaw, including
   upper hair and headwear. The neck belongs to the body.
2. Central upper garment with the full neck to the jaw, collar and any
   attached chest ornament. Use a descriptive name such as `Blouse`,
   `Jacket`, `Dress` or `Torso`.
3. `Arms, Sleeves and Hands` immediately after the top. Cover both arms
   from shoulders to fingertips with all sleeves, cuffs and gloves.
   Trace each side even under long sleeves.
4. Separate lower garment from waist to hem when present. Keep a one-piece
   dress intact. Identify where shorts or trousers end and exposed legs begin.
5. `Legs and Footwear` for visible legs, feet, socks and shoes. Avoid
   inventing bare legs beneath trousers.
6. Place hair beyond the portrait, a tail, cape and other observed elements
   at their true depth. Finish with background.

**`turbo` · Tachie Classic V1 and `turbo_v2` · Clean V2 Ultra-Turbo**

For Tachie Body, Ming receives **only the description** for each numbered
slot. Name the subject inside the caption. Other passes and Standard also
send the layer name. For a typical standing figure, mirror Flow's template
below. These positions are one-based for readability.

| Position | Content | Role |
| --- | --- | --- |
| 1–6 | `Accessories`, `Front Hair`, `Eyebrows`, `Eyes`, `Mouth`, `Head (Source Base)` | `head` for visible head elements |
| 7 | `Arms, Sleeves and Hands`, including cuffs and fingertips | `part` |
| 8 | Central top with full neck, collar and chest trim | `part` |
| Next | Separate lower garment if present, then visible `Legs and Footwear` | One `part` per group |
| Next | `Back Hair` | Short hair uses `head`. Keep only lengths below the shoulders as `part` for long hair. |
| As visible | Independent rear elements | `part` |
| Last | `Background` | `background` |

The local template reserves the first eight slots and Back Hair even if
an element is absent. Preserve those missing positions with `discard` and
a caption like `Accessories absent, leave this layer transparent.` Avoid
extra placeholders elsewhere. All visible `head` slots merge into a single
guide at the first guide position. Omit a redundant complete head slot.

- **V1**. Limit front locks to the collar. Define touching boundaries
  between hair, cloth, sleeves and legs, especially at similar colors.
- **V2**. Trace front strands across shoulders, clothing and arms. Describe
  continuous cloth behind them. Assign wide folded sleeves to arms and
  rear locks behind the figure. Check for long strands stretching the guide.
- For very different anatomy, adapt the manual plan to visible parts and
  depth. Respect the selected model. A nonhuman character still needs a
  real region matching its portrait for alignment. Explain the limitation
  if there is no corresponding region.

## Details by parent

Inspect the input first. For face refinement, preview the portrait base
using its own Head index. For other parts preview the Body parent.

| Parent | Front-to-back children |
| --- | --- |
| Guide with `role: "head"` | Pass its **Body index** as `parent`. Flow substitutes only the portrait's `Head (Source Base)` if that exact name exists. Separate `Face Base` down to the jaw, visible `Ears` with `split: "Ear"`, and residual portrait neck as `discard`. This route requires the named base. |
| Central top | When the neck is visible or its top leaked into the guide, start with exact `Head` and `role: "discard"`. Then separate movable ornaments, `Collar`, garment fabric with an open neckline, `Neck` as `part` and background. |
| `Arms, Sleeves and Hands` | `Upper Arms and Sleeves` to elbow, `Forearms` to wrist, `Hands` to fingertips. Use `split` values `Upper Arm`, `Forearm` and `Hand` for disjoint pairs. Keep fitted sleeves on the segment they cover. Separate freely hanging fabric when it moves independently. |
| `Legs and Footwear` | For two distinct legs with shoes, use separate `Left Leg` and `Right Leg` slots from visible top to ankle without `split`, then `Shoes` with `split: "Shoe"`. This reduces leakage of an entire leg into footwear. For boots use the boot opening as boundary. Respect the pose and actual limb count. |
| Other parents | Separate visible loose ribbons, pendants, flaps, tassels, straps and dangling pieces by motion. For two disjoint wings use `split: "Wing"`. A tail, skirt or rigid prop may be indivisible. |

**Neck recovery.** The exact `Head` discard slot brings the full-pose
guide into the upper garment input. Use it there only, never on the
portrait base. Inspect `Neck` for continuous skin from the jaw shadow
through the collarbones to the bottom of the opening. A triangle of chest
skin alone indicates a cut-off neck. The head must overlap the neck.
The garment and collar cover the neck and the bow sits above the collar
inside the garment group. If the neck is completely concealed, avoid
inventing it. Report missing source pixels if the combined input lacks them.

**Lossless pass-through.** For an indivisible parent, supply exactly two
slots. The first must be a `part` matching the parent name character for
character with no `split`. End with `background`. This completes that parent
using the original RGBA pixels without running Ming. Reserve this for
genuinely indivisible parts.

## Diagnose the output

- Compare the plan, actual list and isolated preview of every expected
  part. Missing content, blank masks, contamination and incorrect depth
  need different fixes. Input and output counts can legitimately differ.
- If one arm joins the shirt, the other joins the legs and a leg joins
  the shoes, correct Body. Explicitly assign both complete arms, remove
  sleeves from the central garment, describe both legs together through
  the feet and check profile order. A child pass cannot retrieve pixels
  from a sibling group.
- With clean Body parents, fix a missing collar, ear, hand or shoe on
  that single detail pass. For a blank brow or mouth check visibility,
  duplication on the base, color, shape and placement. Merge a requested
  feature into another part only if inseparable and authorized.
- Flow replaces the guide with all portrait layers using one scale,
  horizontal centering and bottom alignment. Portrait neck is excluded.
  For a displaced face, check guide bounds, hair tails, captured neck
  and stray portrait pixels. Keep facial features registered together.
  Inspect the chin-to-neck joint in the assembled result.
- Check negative space between limbs, background residue, lost tips,
  duplicate outlines and holes. A static composite can hide errors under
  another layer. Inspect the isolated parts for motion readiness. Actual
  deformation and hidden anatomy cannot be verified from these previews.
