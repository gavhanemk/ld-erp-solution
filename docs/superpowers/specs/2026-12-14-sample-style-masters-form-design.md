# A sample's style made on the Masters style form — design

Owner, 14 Dec 2026: "in system masters module we have different form for style creation and this module have different, please keep same form for style here also". Approved with "ok".

## Why
A style is a style wherever it is made. Today a sample's **Create development style** window has five boxes (name, garment, season, size run, typed colours), while **Masters → Styles → New Style** has Style, Construction, Size & Colour, Retail Label and Routing. Two forms for one record drift apart and teach staff two ways.

## Goals
- On a sample, **Create development style**, **Edit style** and **Add colour** open the Masters New Style form itself (same window, fields, sections, order and pickers), not a copy.
- **Brand** fixed to the request's brand; **style name**, **garment type** and **season** start from the request; the **style code** preview as in Masters (LDCM-SH-2701).
- One save does what the sample's save does today: makes (or changes) the style, links it to the request, keeps it **In development**, and refits the draft specification's colour grid. All or nothing.
- **Colours** come from Masters → Parameters → Colour, as in Masters. The picker's **+ New colour** adds the buyer's colour to that master on the spot (owner's pick: "Add it from the picker"); one spelling everywhere still holds.
- As today, **no Masters rights are needed** to make a sample's style: someone with Sampling rights can read the form's lists and add a colour from a sample.

## Non-goals
- **Use an existing style** stays as it is.
- The sample's **Route** part (its making steps) is unchanged; the form's **Routing** section is the style's production routing, as in Masters.
- No change to who may edit a production style (still Masters → Styles only).

## Approaches
- **A. The Masters form itself, saved through the sample (picked).** The shared form window takes a save of its own; the sample passes one that goes to its own style actions. The Masters save rules (colours from the master, wash care, dropdown lists, fabric, routing, code) move into one shared place both saves call.
- **B. Restyle the sample window to look like Masters.** Rejected: a second form that drifts, the problem being fixed.
- **C. Make the style in Masters, then link it.** Rejected: two screens and two saves, and the style would not start In development.

## Decided
- Colours: the picker's **+ New colour** on a sample is offered to anyone who may make the sample's style; it adds to Parameters → Colour through a sampling route that uses the same code as Masters' own add. In Masters the button stays as it is (Parameters create right).
- The form's other "+ Add new" buttons (size run, fabric, wash care, dropdown lists, routing changes) keep their Masters rights: shown only to those who have them.
- A colour a sample style already has that is not in the Colours master (typed before) stays, as the Masters picker already allows.
- The form's lists (colours, size runs, garment/collar/sleeve/fit lists, wash care, fabrics, routing choices, next code) are readable with Sampling create or edit rights as well as Masters view.

## Left to the builder
- Field-by-field wiring of the sample's save to the shared rules; how the existing sample checks are updated for colours now coming from the master.
